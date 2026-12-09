/**
 * RFC 5322/MIME construction for Gmail's raw message API.
 *
 * Headers are newline-cleaned by validation and encoded here. Bodies and
 * attachments are base64 transfer encoded so arbitrary UTF-8/binary data cannot
 * break MIME boundaries.
 */
import "server-only";
import { randomBytes } from "node:crypto";

export interface GmailOutgoingAttachment {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

function encodedHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function wrapEncoded(value: string): string {
  return value.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

function encodeText(value: string): string {
  return wrapEncoded(Buffer.from(value, "utf8").toString("base64"));
}

function encodeBytes(value: Uint8Array): string {
  return wrapEncoded(Buffer.from(value).toString("base64"));
}

function boundary(label: string): string {
  return `bc_${label}_${randomBytes(18).toString("hex")}`;
}

function safeContentType(value: string): string {
  const normalized = value
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  return normalized && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(normalized)
    ? normalized
    : "application/octet-stream";
}

function safeFilename(value: string): string {
  const leaf = value.split(/[\\/]/).at(-1) ?? "attachment";
  return (
    leaf
      .normalize("NFKC")
      .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, "_")
      .replace(/^\.+/, "")
      .replace(/[. ]+$/, "")
      .trim()
      .slice(0, 180) || "attachment"
  );
}

function alternativePart(
  text: string,
  html: string,
  alternativeBoundary: string
): string {
  return [
    `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
    "",
    `--${alternativeBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodeText(text),
    `--${alternativeBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodeText(html),
    `--${alternativeBoundary}--`,
  ].join("\r\n");
}

export function buildGmailMimeMessage(args: {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  html: string;
  inReplyTo?: string;
  references?: string;
  attachments?: GmailOutgoingAttachment[];
}): string {
  const attachments = args.attachments ?? [];
  const alternativeBoundary = boundary("alternative");
  const headers = [
    `From: ${args.from}`,
    `To: ${args.to.join(", ")}`,
    ...(args.cc.length > 0 ? [`Cc: ${args.cc.join(", ")}`] : []),
    `Subject: ${encodedHeader(args.subject)}`,
    ...(args.inReplyTo ? [`In-Reply-To: ${args.inReplyTo}`] : []),
    ...(args.references ? [`References: ${args.references}`] : []),
    "MIME-Version: 1.0",
  ];

  if (attachments.length === 0) {
    return [
      ...headers,
      alternativePart(args.text, args.html, alternativeBoundary),
    ].join("\r\n");
  }

  const mixedBoundary = boundary("mixed");
  const parts = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    "",
    `--${mixedBoundary}`,
    alternativePart(args.text, args.html, alternativeBoundary),
  ];
  for (const attachment of attachments) {
    const filename = safeFilename(attachment.filename);
    const encodedFilename = encodeURIComponent(filename);
    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${safeContentType(
        attachment.contentType
      )}; name="${encodedHeader(filename)}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${encodedHeader(
        filename
      )}"; filename*=UTF-8''${encodedFilename}`,
      "",
      encodeBytes(attachment.bytes)
    );
  }
  parts.push(`--${mixedBoundary}--`);
  return parts.join("\r\n");
}
