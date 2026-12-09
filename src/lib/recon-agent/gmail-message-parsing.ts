/** Pure parsing helpers for connected-Gmail payment intake. */
import type { Attachment, ParsedMail } from "mailparser";

/** Best-effort auth summary. Missing headers are unknown, never a drop. */
export function readAuthResults(mail: ParsedMail): { dkim: string | null; spf: string | null } {
  const raw = mail.headerLines?.find((h) => h.key === "authentication-results")?.line ?? "";
  const dkim = /dkim=(\w+)/i.exec(raw)?.[1]?.toLowerCase() ?? null;
  const spf = /spf=(\w+)/i.exec(raw)?.[1]?.toLowerCase() ?? null;
  return { dkim, spf };
}

const SUPPORTED_ENCODINGS: Record<string, BufferEncoding> = {
  "utf-8": "utf-8",
  utf8: "utf-8",
  "us-ascii": "ascii",
  ascii: "ascii",
  "iso-8859-1": "latin1",
  latin1: "latin1",
  "windows-1252": "latin1",
  "utf-16le": "utf16le",
};

export function decodeTextAttachment(att: Attachment): string {
  if (!Buffer.isBuffer(att.content)) return "";
  const charsetMatch = /charset=["']?([\w-]+)/i.exec(att.contentType ?? "");
  const encoding = SUPPORTED_ENCODINGS[charsetMatch?.[1]?.toLowerCase() ?? ""] ?? "utf-8";
  return att.content.toString(encoding);
}

/** Filename is authoritative when senders mislabel text as octet-stream. */
export function isTextishAttachment(att: Attachment): boolean {
  const mime = (att.contentType ?? "").toLowerCase();
  if (["text/csv", "application/csv", "text/plain", "text/html"].includes(mime)) {
    return true;
  }
  const name = (att.filename ?? "").toLowerCase();
  return [".csv", ".txt", ".html", ".htm"].some((suffix) => name.endsWith(suffix));
}

/** Small inline images are overwhelmingly signature logos/tracking pixels. */
export const MIN_OCR_IMAGE_BYTES = 15 * 1024;

export function isOcrWorthyImage(att: Attachment): boolean {
  return Buffer.isBuffer(att.content) && att.content.length >= MIN_OCR_IMAGE_BYTES;
}

/** Minimal HTML-to-text conversion for markup inside a text/plain part. */
export function htmlToPlainText(html: string): string {
  if (typeof html !== "string" || html === "") return "";
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(?:td|th|tr|p|div|h[1-6]|li|table)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#(\d+);/g, (_match, digits) => String.fromCharCode(Number(digits)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
