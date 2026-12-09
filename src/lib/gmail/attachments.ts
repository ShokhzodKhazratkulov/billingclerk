/**
 * Bounded Gmail attachment retrieval.
 *
 * Both provider calls go through gmailFetch, which resolves an org-scoped Active
 * connection and enforces its 20-second transport deadline. Metadata is checked
 * before fetching bytes, then the encoded and decoded payloads are independently
 * bounded before anything reaches a route response.
 */
import "server-only";
import { gmailFetch } from "@/lib/gmail/client";

const MAX_MIME_DEPTH = 30;
const MAX_MIME_PARTS = 500;
export const MAX_GMAIL_ATTACHMENT_BYTES = 4_000_000;
export const GMAIL_ATTACHMENT_TIMEOUT_MS = 25_000;
const MAX_ENCODED_ATTACHMENT_CHARS =
  Math.ceil((MAX_GMAIL_ATTACHMENT_BYTES * 4) / 3) + 4;
const MAX_FILENAME_CHARS = 180;

interface GmailPart {
  mimeType?: string;
  filename?: string;
  body?: {
    attachmentId?: string;
    size?: number;
  };
  parts?: GmailPart[];
}

interface GmailAttachmentMessage {
  payload?: GmailPart;
}

interface GmailAttachmentBody {
  data?: unknown;
  size?: unknown;
}

export type GmailAttachmentErrorCode =
  | "not_found"
  | "too_large"
  | "invalid_payload";

export class GmailAttachmentDownloadError extends Error {
  constructor(public readonly code: GmailAttachmentErrorCode) {
    super(`Gmail attachment ${code}`);
    this.name = "GmailAttachmentDownloadError";
  }
}

export interface GmailAttachmentDownload {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

const SAFE_CONTENT_TYPES = new Set([
  "application/gzip",
  "application/json",
  "application/msword",
  "application/pdf",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/zip",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/csv",
  "text/plain",
]);

function findAttachment(
  part: GmailPart | undefined,
  attachmentId: string
): GmailPart | null {
  if (!part) return null;
  let visited = 0;
  const visit = (node: GmailPart, depth: number): GmailPart | null => {
    if (depth > MAX_MIME_DEPTH || visited >= MAX_MIME_PARTS) return null;
    visited += 1;
    if (node.body?.attachmentId === attachmentId) return node;
    for (const child of node.parts ?? []) {
      const found = visit(child, depth + 1);
      if (found) return found;
      if (visited >= MAX_MIME_PARTS) break;
    }
    return null;
  };
  return visit(part, 0);
}

function safeFilename(value: string | undefined): string {
  const leaf = (value ?? "").split(/[\\/]/).at(-1) ?? "";
  const normalized = leaf
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();
  let filename = Array.from(normalized)
    .map((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 0xd800 && codePoint <= 0xdfff ? "_" : character;
    })
    .slice(0, MAX_FILENAME_CHARS)
    .join("");
  if (
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)
  ) {
    filename = `_${filename}`;
  }
  return filename || "attachment";
}

function safeContentType(value: string | undefined): string {
  const normalized = (value ?? "")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase()
    .slice(0, 200);
  return normalized && SAFE_CONTENT_TYPES.has(normalized)
    ? normalized
    : "application/octet-stream";
}

function validBase64(value: string): boolean {
  if (value === "") return true;
  const withoutPadding = value.replace(/={1,2}$/, "");
  return (
    /^[A-Za-z0-9+/_-]+={0,2}$/.test(value) &&
    !(/[+\/]/.test(withoutPadding) && /[-_]/.test(withoutPadding)) &&
    withoutPadding.length % 4 !== 1
  );
}

export async function getGmailAttachment(args: {
  orgId: string;
  connectionId: string;
  messageId: string;
  attachmentId: string;
}): Promise<GmailAttachmentDownload> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    GMAIL_ATTACHMENT_TIMEOUT_MS
  );
  try {
    return await getGmailAttachmentWithSignal(args, controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

async function getGmailAttachmentWithSignal(
  args: {
    orgId: string;
    connectionId: string;
    messageId: string;
    attachmentId: string;
  },
  signal: AbortSignal
): Promise<GmailAttachmentDownload> {
  const message = await gmailFetch<GmailAttachmentMessage>(
    args.orgId,
    args.connectionId,
    `/messages/${encodeURIComponent(args.messageId)}?format=full`,
    { signal }
  );
  const part = findAttachment(message.payload, args.attachmentId);
  if (!part) throw new GmailAttachmentDownloadError("not_found");

  const metadataSize = part.body?.size;
  if (
    typeof metadataSize !== "number" ||
    !Number.isSafeInteger(metadataSize) ||
    metadataSize < 0
  ) {
    throw new GmailAttachmentDownloadError("invalid_payload");
  }
  if (metadataSize > MAX_GMAIL_ATTACHMENT_BYTES) {
    throw new GmailAttachmentDownloadError("too_large");
  }

  const response = await gmailFetch<GmailAttachmentBody>(
    args.orgId,
    args.connectionId,
    `/messages/${encodeURIComponent(args.messageId)}/attachments/${encodeURIComponent(args.attachmentId)}`,
    { signal }
  );
  if (
    typeof response.data !== "string" ||
    response.data.length > MAX_ENCODED_ATTACHMENT_CHARS ||
    !validBase64(response.data) ||
    typeof response.size !== "number" ||
    !Number.isSafeInteger(response.size) ||
    response.size < 0
  ) {
    throw new GmailAttachmentDownloadError("invalid_payload");
  }
  if (response.size > MAX_GMAIL_ATTACHMENT_BYTES) {
    throw new GmailAttachmentDownloadError("too_large");
  }

  const decoded = Buffer.from(response.data, "base64url");
  if (decoded.length > MAX_GMAIL_ATTACHMENT_BYTES) {
    throw new GmailAttachmentDownloadError("too_large");
  }
  if (decoded.length !== response.size || decoded.length !== metadataSize) {
    throw new GmailAttachmentDownloadError("invalid_payload");
  }

  return {
    bytes: new Uint8Array(decoded),
    filename: safeFilename(part.filename),
    contentType: safeContentType(part.mimeType),
  };
}
