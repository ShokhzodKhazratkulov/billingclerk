/**
 * Authenticated Google Cloud Pub/Sub ingress for Gmail users.watch events.
 *
 * A 2xx response acknowledges the notification. Valid notifications are
 * acknowledged only after the mailbox processor resolves. Authenticated but
 * permanently malformed provider payloads are logged with privacy-safe reason
 * metadata and acknowledged so one poison event cannot retry forever.
 * Configuration and processing failures remain retryable.
 */
import { z } from "zod";
import { verifyGmailPubSubAuthorization } from "@/lib/gmail/pubsub-auth";
import { processGmailPushNotification } from "@/lib/gmail/push";
import { GMAIL_ROUTE_WORK_BUDGET_MS } from "@/lib/gmail/work-deadline";
import { withGmailRequestDeadline } from "@/lib/gmail/request-deadline";
import { classifyGmailCatchUpError } from "@/lib/gmail/watch-renewal-errors";
import { captureError, observeWarning } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_ENVELOPE_BYTES = 16_384;
const MAX_ENCODED_DATA_LENGTH = 4_096;
const MAX_DECODED_DATA_BYTES = 2_048;

const boundedAttributesSchema = z
  .record(z.string().min(1).max(256), z.string().max(1_024))
  .refine((value) => Object.keys(value).length <= 100);

const encodedDataSchema = z
  .string()
  .min(2)
  .max(MAX_ENCODED_DATA_LENGTH)
  .refine((value) => {
    const withoutPadding = value.replace(/={1,2}$/, "");
    const validAlphabet =
      /^[A-Za-z0-9+/_-]+={0,2}$/.test(value) &&
      !(/[+\/]/.test(withoutPadding) && /[-_]/.test(withoutPadding));
    return validAlphabet && withoutPadding.length % 4 !== 1;
  });

const messageIdSchema = z.string().min(1).max(200);
const publishTimeSchema = z.iso.datetime({ offset: true }).max(64);

/**
 * Google includes the original protobuf snake_case names alongside the JSON
 * camelCase names in wrapped Pub/Sub push requests.
 */
const pubSubMessageSchema = z
  .object({
    data: encodedDataSchema,
    messageId: messageIdSchema,
    message_id: messageIdSchema.optional(),
    publishTime: publishTimeSchema,
    publish_time: publishTimeSchema.optional(),
    attributes: boundedAttributesSchema.optional(),
    orderingKey: z.string().max(1_024).optional(),
  })
  // Pub/Sub may add metadata fields over time. The fields we consume remain
  // strictly bounded above, while unrelated provider metadata is ignored.
  .strip()
  .superRefine((message, context) => {
    if (
      message.message_id !== undefined &&
      message.message_id !== message.messageId
    ) {
      context.addIssue({
        code: "custom",
        path: ["message_id"],
        message: "Pub/Sub message ID aliases must match",
      });
    }
    if (
      message.publish_time !== undefined &&
      message.publish_time !== message.publishTime
    ) {
      context.addIssue({
        code: "custom",
        path: ["publish_time"],
        message: "Pub/Sub publish-time aliases must match",
      });
    }
  });

const pubSubEnvelopeSchema = z
  .object({
    message: pubSubMessageSchema,
    subscription: z.string().min(1).max(512),
    deliveryAttempt: z.number().int().positive().max(100_000).optional(),
  })
  .strip();

const gmailNotificationSchema = z
  .object({
    emailAddress: z.email().max(320).transform((value) => value.toLowerCase()),
    historyId: z.string().regex(/^[1-9][0-9]{0,31}$/),
  })
  .strip();

type GmailPubSubEnvelopeErrorCode =
  | "missing_subscription_config"
  | "subscription_mismatch"
  | "invalid_content_type"
  | "invalid_content_length"
  | "invalid_body_size"
  | "invalid_json"
  | "invalid_envelope_schema"
  | "invalid_notification_size"
  | "invalid_notification_utf8"
  | "invalid_notification_json"
  | "invalid_notification_schema";

class GmailPubSubEnvelopeError extends Error {
  constructor(
    public readonly code: GmailPubSubEnvelopeErrorCode,
    public readonly retryable: boolean,
    public readonly metadata: Readonly<Record<string, unknown>> = {}
  ) {
    super(`Gmail Pub/Sub envelope rejected: ${code}`);
    this.name = "GmailPubSubEnvelopeError";
  }
}

const SAFE_SCHEMA_PATH_SEGMENTS = new Set([
  "message",
  "data",
  "messageId",
  "message_id",
  "publishTime",
  "publish_time",
  "attributes",
  "orderingKey",
  "subscription",
  "deliveryAttempt",
  "emailAddress",
  "historyId",
]);

function schemaIssueMetadata(error: z.ZodError): {
  schemaIssues: { code: string; path: string }[];
} {
  return {
    // Do not log issue messages: an unrecognized-key message can echo an
    // attacker-controlled key. Codes and paths expose only our schema shape.
    schemaIssues: error.issues.slice(0, 20).map((issue) => ({
      code: issue.code,
      path: issue.path
        .map((segment) =>
          typeof segment === "string" &&
          SAFE_SCHEMA_PATH_SEGMENTS.has(segment)
            ? segment
            : "*"
        )
        .join("."),
    })),
  };
}

function decodeNotification(data: string): {
  emailAddress: string;
  historyId: string;
} {
  const bytes = Buffer.from(data, "base64url");
  if (bytes.length === 0 || bytes.length > MAX_DECODED_DATA_BYTES) {
    throw new GmailPubSubEnvelopeError(
      "invalid_notification_size",
      false,
      { decodedBytes: bytes.length }
    );
  }

  let json: string;
  try {
    json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new GmailPubSubEnvelopeError(
      "invalid_notification_utf8",
      false,
      { decodedBytes: bytes.length }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new GmailPubSubEnvelopeError(
      "invalid_notification_json",
      false,
      { decodedBytes: bytes.length }
    );
  }

  // Gmail documents historyId as a JSON string. Production Pub/Sub delivery
  // has also emitted an unquoted uint64 token. Normalize that one exact shape
  // from the raw JSON so IDs above Number.MAX_SAFE_INTEGER never lose digits.
  const historyKeyMatches = [...json.matchAll(/"historyId"\s*:/g)];
  const rawHistoryId =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { historyId?: unknown }).historyId
      : undefined;
  if (historyKeyMatches.length !== 1) {
    throw new GmailPubSubEnvelopeError(
      "invalid_notification_schema",
      false,
      {
        schemaIssues: [{ code: "custom", path: "historyId" }],
        historyIdType:
          rawHistoryId === null ? "null" : typeof rawHistoryId,
      }
    );
  }
  const numericHistoryMatches = [
    ...json.matchAll(/"historyId"\s*:\s*([1-9][0-9]{0,31})(?=\s*[,}])/g),
  ];
  const normalized =
    typeof rawHistoryId === "number" && numericHistoryMatches.length === 1
      ? {
          ...(parsed as Record<string, unknown>),
          historyId: numericHistoryMatches[0][1],
        }
      : parsed;
  const notification = gmailNotificationSchema.safeParse(normalized);
  if (!notification.success) {
    throw new GmailPubSubEnvelopeError(
      "invalid_notification_schema",
      false,
      {
        ...schemaIssueMetadata(notification.error),
        historyIdType:
          rawHistoryId === null ? "null" : typeof rawHistoryId,
      }
    );
  }
  return notification.data;
}

async function parseEnvelope(request: Request): Promise<{
  emailAddress: string;
  historyId: string;
  messageId: string;
}> {
  const expectedSubscription = process.env.GMAIL_PUBSUB_SUBSCRIPTION;
  if (!expectedSubscription) {
    throw new GmailPubSubEnvelopeError(
      "missing_subscription_config",
      true
    );
  }

  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (contentType !== "application/json") {
    throw new GmailPubSubEnvelopeError("invalid_content_type", false, {
      contentTypePresent: Boolean(contentType),
    });
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (
      !Number.isSafeInteger(declared) ||
      declared < 0 ||
      declared > MAX_ENVELOPE_BYTES
    ) {
      throw new GmailPubSubEnvelopeError("invalid_content_length", false, {
        declaredBytes: Number.isSafeInteger(declared) ? declared : null,
      });
    }
  }

  const raw = await request.text();
  const bodyBytes = Buffer.byteLength(raw, "utf8");
  if (!raw || bodyBytes > MAX_ENVELOPE_BYTES) {
    throw new GmailPubSubEnvelopeError("invalid_body_size", false, {
      bodyBytes,
    });
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new GmailPubSubEnvelopeError("invalid_json", false, {
      bodyBytes,
    });
  }
  const envelope = pubSubEnvelopeSchema.safeParse(value);
  if (!envelope.success) {
    throw new GmailPubSubEnvelopeError(
      "invalid_envelope_schema",
      false,
      schemaIssueMetadata(envelope.error)
    );
  }
  if (envelope.data.subscription !== expectedSubscription) {
    throw new GmailPubSubEnvelopeError(
      "subscription_mismatch",
      true
    );
  }

  return {
    ...decodeNotification(envelope.data.message.data),
    messageId: envelope.data.message.messageId,
  };
}

export async function POST(request: Request): Promise<Response> {
  const deadlineAtMs = Date.now() + GMAIL_ROUTE_WORK_BUDGET_MS;
  try {
    await verifyGmailPubSubAuthorization(
      request.headers.get("authorization")
    );
  } catch {
    return new Response(null, { status: 401 });
  }

  let notification: Awaited<ReturnType<typeof parseEnvelope>>;
  try {
    notification = await parseEnvelope(request);
  } catch (error) {
    if (error instanceof GmailPubSubEnvelopeError) {
      captureError(error, {
        scope: "api.gmail.push.envelope",
        extra: {
          reason: error.code,
          retryable: error.retryable,
          ...error.metadata,
        },
      });
      return new Response(null, { status: error.retryable ? 503 : 204 });
    }
    // Never forward an unexpected parser exception directly: a platform/body
    // reader error is outside our schema and could echo request content.
    captureError(
      new Error("Unexpected Gmail Pub/Sub envelope parsing failure"),
      {
        scope: "api.gmail.push.envelope",
        extra: {
          reason: "unexpected_parser_failure",
          retryable: true,
        },
      }
    );
    return new Response(null, { status: 500 });
  }

  try {
    await withGmailRequestDeadline(deadlineAtMs, () =>
      processGmailPushNotification(
        notification.emailAddress,
        notification.historyId,
        { deadlineAtMs }
      )
    );
    return new Response(null, { status: 204 });
  } catch (error) {
    const classification = classifyGmailCatchUpError(error);
    if (classification.deferred) {
      // Pub/Sub still receives a retryable response, but bounded work and lock
      // contention are expected control flow rather than Sentry incidents.
      observeWarning("Gmail push deferred for safe retry", {
        scope: "api.gmail.push.POST",
        extra: {
          reason: classification.code,
          pubSubMessageId: notification.messageId,
        },
      });
      return new Response(null, { status: 500 });
    }
    captureError(error, {
      scope: "api.gmail.push.POST",
      extra: {
        reason: classification.code,
        pubSubMessageId: notification.messageId,
      },
    });
    return new Response(null, { status: 500 });
  }
}
