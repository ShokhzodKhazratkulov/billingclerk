/**
 * Authenticated, opaque continuation for the manual Gmail sweep.
 *
 * Gmail page tokens never cross the trust boundary in plaintext. The envelope
 * binds the provider cursor to one org, connection, and exact date range, so a
 * client cannot splice a token across tenants/mailboxes/searches or modify the
 * mid-page checkpoint.
 */
import "server-only";
import crypto from "node:crypto";
import { deriveGmailInfrastructureKey } from "@/lib/gmail/token-crypto";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PURPOSE = "sync-continuation:v1";
const AAD = Buffer.from("billingclerk:gmail-sync-continuation:v1", "utf8");

export interface GmailSyncCursor {
  /** Gmail token for the page that must be fetched next; null means page one. */
  pageToken: string | null;
  /**
   * Last completely visited message on that page. If Gmail changes the page
   * before continuation, a missing checkpoint restarts the page (duplicates
   * are idempotent) rather than skipping unknown mail.
   */
  afterMessageId: string | null;
}

export interface GmailSyncContinuationBinding {
  orgId: string;
  connectionId: string;
  from?: string;
  to?: string;
}

interface GmailSyncContinuationPayload {
  v: 1;
  orgId: string;
  connectionId: string;
  from: string | null;
  to: string | null;
  pageToken: string | null;
  afterMessageId: string | null;
}

export class GmailSyncContinuationError extends Error {
  constructor() {
    super("Invalid Gmail sync continuation");
    this.name = "GmailSyncContinuationError";
  }
}

function invalid(): never {
  throw new GmailSyncContinuationError();
}

function validOptionalString(
  value: unknown,
  max: number
): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && value.length > 0 && value.length <= max)
  );
}

function validPayload(value: unknown): value is GmailSyncContinuationPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Partial<GmailSyncContinuationPayload>;
  return (
    payload.v === 1 &&
    typeof payload.orgId === "string" &&
    /^[a-zA-Z0-9_-]+$/.test(payload.orgId) &&
    payload.orgId.length <= GMAIL_INPUT_LIMITS.id &&
    typeof payload.connectionId === "string" &&
    /^[a-zA-Z0-9_-]+$/.test(payload.connectionId) &&
    payload.connectionId.length <= GMAIL_INPUT_LIMITS.id &&
    validOptionalString(payload.from, 10) &&
    validOptionalString(payload.to, 10) &&
    validOptionalString(payload.pageToken, GMAIL_INPUT_LIMITS.pageToken) &&
    validOptionalString(payload.afterMessageId, GMAIL_INPUT_LIMITS.id)
  );
}

function normalizedBinding(binding: GmailSyncContinuationBinding) {
  return {
    orgId: binding.orgId,
    connectionId: binding.connectionId,
    from: binding.from ?? null,
    to: binding.to ?? null,
  };
}

export function encodeGmailSyncContinuation(
  binding: GmailSyncContinuationBinding,
  cursor: GmailSyncCursor
): string {
  const payload: GmailSyncContinuationPayload = {
    v: 1,
    ...normalizedBinding(binding),
    pageToken: cursor.pageToken,
    afterMessageId: cursor.afterMessageId,
  };
  if (!validPayload(payload)) invalid();

  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    deriveGmailInfrastructureKey(PURPOSE),
    iv
  );
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decodeGmailSyncContinuation(
  token: string,
  expected: GmailSyncContinuationBinding
): GmailSyncCursor {
  if (
    !token ||
    token.length > GMAIL_INPUT_LIMITS.syncContinuation
  ) {
    invalid();
  }
  const [version, ivRaw, tagRaw, ciphertextRaw, extra] = token.split(".");
  if (
    extra !== undefined ||
    version !== VERSION ||
    !ivRaw ||
    !tagRaw ||
    !ciphertextRaw
  ) {
    invalid();
  }

  try {
    const iv = Buffer.from(ivRaw, "base64url");
    const tag = Buffer.from(tagRaw, "base64url");
    const ciphertext = Buffer.from(ciphertextRaw, "base64url");
    if (
      iv.length !== IV_BYTES ||
      tag.length !== TAG_BYTES ||
      ciphertext.length === 0
    ) {
      invalid();
    }
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      deriveGmailInfrastructureKey(PURPOSE),
      iv
    );
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    const payload: unknown = JSON.parse(plaintext);
    if (!validPayload(payload)) invalid();

    const binding = normalizedBinding(expected);
    if (
      payload.orgId !== binding.orgId ||
      payload.connectionId !== binding.connectionId ||
      payload.from !== binding.from ||
      payload.to !== binding.to
    ) {
      invalid();
    }
    return {
      pageToken: payload.pageToken,
      afterMessageId: payload.afterMessageId,
    };
  } catch (error) {
    if (error instanceof GmailSyncContinuationError) throw error;
    invalid();
  }
}
