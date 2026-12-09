/** Pure provider-envelope and retry contract for the Gmail Recon bridge. */

export const MAX_GMAIL_RECON_RAW_MESSAGE_BYTES = 30 * 1024 * 1024;
export const MAX_GMAIL_RECON_RAW_MESSAGE_ENCODED_CHARS =
  Math.ceil((MAX_GMAIL_RECON_RAW_MESSAGE_BYTES * 4) / 3) + 4;

export interface GmailReconMessageRef {
  id: string;
  threadId: string;
  labelIds?: string[];
}

export interface GmailRawMessage {
  id?: unknown;
  threadId?: unknown;
  labelIds?: unknown;
  raw?: unknown;
}

export class GmailReconBridgeRetryableError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "processing_pending"
      | "delivery_limit"
      | "deadline_reached"
      | "thread_mismatch"
      | "claim_lost"
      | "processing_failed"
  ) {
    super(message);
    this.name = "GmailReconBridgeRetryableError";
  }
}

export function canonicalGmailHistoryId(value: string): string {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new GmailReconBridgeRetryableError(
      "Gmail recon bridge received an invalid history ID",
      "processing_failed"
    );
  }
  return BigInt(normalized).toString();
}

export function decodeGmailRawMessage(
  response: GmailRawMessage,
  expected: GmailReconMessageRef
): Buffer {
  if (response.id !== expected.id || response.threadId !== expected.threadId) {
    throw new GmailReconBridgeRetryableError(
      "Gmail raw message identity did not match its history reference",
      "thread_mismatch"
    );
  }
  if (
    typeof response.raw !== "string" ||
    response.raw.length < 2 ||
    response.raw.length > MAX_GMAIL_RECON_RAW_MESSAGE_ENCODED_CHARS
  ) {
    throw new Error("Gmail raw message was missing or exceeded the intake limit");
  }
  const withoutPadding = response.raw.replace(/={1,2}$/, "");
  if (
    !/^[A-Za-z0-9_-]+={0,2}$/.test(response.raw) ||
    withoutPadding.length % 4 === 1
  ) {
    throw new Error("Gmail raw message was not valid base64url");
  }
  const decoded = Buffer.from(response.raw, "base64url");
  if (
    decoded.length === 0 ||
    decoded.length > MAX_GMAIL_RECON_RAW_MESSAGE_BYTES
  ) {
    throw new Error("Gmail raw message was empty or exceeded the intake limit");
  }
  return decoded;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function gmailReconErrorCode(error: unknown): string {
  const value =
    error instanceof GmailReconBridgeRetryableError
      ? error.code
      : error instanceof Error
        ? error.name
        : "unknown_error";
  return value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80) || "unknown_error";
}
