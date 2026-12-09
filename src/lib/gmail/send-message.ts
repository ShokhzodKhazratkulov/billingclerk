import "server-only";
import {
  gmailFetch,
  GmailConnectionError,
} from "@/lib/gmail/client";
import {
  buildGmailMimeMessage,
  type GmailOutgoingAttachment,
} from "@/lib/gmail/mime";
import { appendGmailSignature } from "@/lib/gmail/rich-text";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";
import { withOrg } from "@/lib/with-org";

export function isAmbiguousGmailSendFailure(error: unknown): boolean {
  if (!(error instanceof GmailConnectionError)) return false;

  // No response (timeout, abort, connection reset) and an unusable success
  // response are always ambiguous after dispatch.
  if (
    error.requestStage === "dispatch" ||
    error.requestStage === "response_parse"
  ) {
    return true;
  }

  if (error.requestStage !== "response") return false;
  const status = error.providerHttpStatus;
  if (status === null) return false;

  // These statuses can be emitted by an intermediary or by Gmail after work
  // started. Conservatively block automatic replay of the same requestId.
  return (
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  );
}

export async function sendGmailMessage(args: {
  orgId: string;
  connectionId: string;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  bodyHtml?: string;
  includeSignature?: boolean;
  attachments?: GmailOutgoingAttachment[];
  threadId?: string;
  inReplyTo?: string;
  references?: string;
}): Promise<{ id: string; threadId: string }> {
  const connection = await withOrg(args.orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: {
        id: args.connectionId,
        orgId: args.orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
      },
      select: {
        emailAddress: true,
        signatureHtml: true,
        signatureText: true,
        signatureEnabled: true,
      },
    })
  );
  if (!connection) throw new Error("Active Gmail connection not found");

  const content = appendGmailSignature({
    bodyText: args.body,
    bodyHtml: args.bodyHtml,
    signatureHtml:
      args.includeSignature && connection.signatureEnabled
        ? connection.signatureHtml
        : null,
    signatureText:
      args.includeSignature && connection.signatureEnabled
        ? connection.signatureText
        : null,
  });
  const raw = Buffer.from(
    buildGmailMimeMessage({
      from: connection.emailAddress,
      to: args.to,
      cc: args.cc ?? [],
      subject: args.subject,
      text: content.text,
      html: content.html,
      inReplyTo: args.inReplyTo,
      references: args.references,
      attachments: args.attachments,
    }),
    "utf8"
  ).toString("base64url");

  const sent: unknown = await gmailFetch(
    args.orgId,
    args.connectionId,
    "/messages/send",
    {
      method: "POST",
      body: JSON.stringify({
        raw,
        ...(args.threadId ? { threadId: args.threadId } : {}),
      }),
    }
  );
  if (
    !sent ||
    typeof sent !== "object" ||
    typeof (sent as { id?: unknown }).id !== "string" ||
    !(sent as { id: string }).id ||
    typeof (sent as { threadId?: unknown }).threadId !== "string" ||
    !(sent as { threadId: string }).threadId
  ) {
    // The provider already returned a success response at this point. Missing
    // IDs make the exact delivery state unknowable, so retain the post-dispatch
    // stage instead of exposing a generic error that could be retried.
    throw new GmailConnectionError(
      "Gmail returned an invalid send response",
      "google_error",
      { requestStage: "response_parse" }
    );
  }
  return {
    id: (sent as { id: string }).id,
    threadId: (sent as { threadId: string }).threadId,
  };
}
