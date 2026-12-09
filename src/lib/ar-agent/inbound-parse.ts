/**
 * Dunning Reply Agent — the inbound WIRE FORMAT: Resend's `email.received`
 * envelope, its header/from/attachment shapes, and the total, never-throwing
 * parsers over them.
 *
 * EXTRACTED FROM `./inbound.ts` (Phase 2B) to pay for that file's projection
 * dual-write: `inbound.ts` sat exactly at its `scripts/check-loc.mjs` pin (779),
 * and the ratchet only tightens — a pin bump is not an option, so the file was
 * split along the seam it already had. This half is the PURE one (node `Buffer`
 * only, no `db`/`with-org`/`server-only`); the other half keeps the tenant
 * writes. `./inbound.ts` re-exports every public symbol below, so no importer
 * — route, test, or otherwise — changed.
 *
 * TOTALITY IS THE CONTRACT HERE. Every function below is reachable from a
 * webhook body an external party controls, and a throw becomes an HTTP 500,
 * which becomes a Resend retry storm against a deterministic failure. So each
 * one degrades (null / empty / skip) rather than throwing, for ANY input.
 */

// ────────────────────────────────────────────────────────────────────────────
// Attachment capture (D2) — broker remittance PDFs / images arrive as inbound
// attachments; persist each as a Document (source "email") tied to the reply.
// ────────────────────────────────────────────────────────────────────────────

/** 10MB cap per attachment — the SAME limit /api/upload enforces (reused, not
 *  re-invented). A larger attachment is skipped (never persisted), never a 500. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Mime whitelist for captured attachments — the /api/upload list MINUS the text
 *  types (a broker's remittance evidence is a PDF or an image; a text/csv part is
 *  noise here). An attachment outside this set is skipped, not stored. */
const ATTACHMENT_MIME_WHITELIST: readonly string[] = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
];

// ────────────────────────────────────────────────────────────────────────────

/** The fields we pull from a Resend `email.received` event. */
export interface ParsedInboundEmail {
  providerMessageId: string;
  from: string;
  to: string[];
  subject: string | null;
  text: string;
  /** In-Reply-To message id(s) — the threading anchor(s) to DunningEvent.messageId. */
  inReplyTo: string[];
  receivedAt: Date;
  /** D2: usable inline attachments (PDF/image, whitelisted + size-capped + decoded).
   *  Empty when none arrived / all were metadata-only. Best-effort supplementary
   *  evidence — the reply text ingest never depends on it. */
  attachments: ParsedAttachment[];
}

/** Crude but dependency-free HTML→text: drop tags, collapse whitespace. Only used
 *  when a reply carries no plain-text part. Good enough to store + let a human
 *  read; R2's classifier does the real parsing. */
export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalize a raw Message-Id header value to bare ids (strip <> and split lists).
 *  In-Reply-To is usually one id; References can be a space/comma list — we accept
 *  either and dedupe. */
export function normalizeMessageIds(raw: unknown): string[] {
  if (raw == null) return [];
  const s = Array.isArray(raw) ? raw.join(" ") : String(raw);
  const ids = s
    .split(/[\s,]+/)
    .map((t) => t.trim().replace(/^<|>$/g, ""))
    .filter((t) => t.length > 0);
  return Array.from(new Set(ids));
}

/** From can be a bare string or an object across Resend versions. */
type InboundFrom = string | { address?: string; email?: string } | undefined;
/** Headers can be an object map or a [{name,value}] array across versions. */
type InboundHeaders = Record<string, unknown> | Array<{ name?: string; value?: string }> | undefined;

/** A permissive view of Resend's inbound event JSON — only the fields we read. */
interface ResendInboundEnvelope {
  type?: string;
  data?: {
    // Resend has used both a nested `email` object and flat fields across versions;
    // accept either. All optional — a missing field degrades, never throws.
    email_id?: string;
    message_id?: string;
    from?: InboundFrom;
    to?: unknown;
    subject?: string;
    text?: string;
    html?: string;
    headers?: InboundHeaders;
    created_at?: string;
    // Attachments. `unknown` on purpose — parseAttachments below validates each
    // entry defensively (may be absent, null, a non-array, or malformed items).
    attachments?: unknown;
  };
  created_at?: string;
}

/** One captured attachment: the DECODED bytes plus the metadata we persist. Only
 *  attachments that carried INLINE base64 content, passed the mime whitelist, and
 *  fit the size cap reach this shape — everything else is dropped by parseAttachments. */
export interface ParsedAttachment {
  filename: string | null;
  contentType: string;
  bytes: Buffer;
}

/**
 * Defensively parse the inbound payload's `attachments` field into decoded,
 * whitelisted, size-capped ParsedAttachment[]. TOTAL by contract — never throws,
 * for ANY input (absent / null / a primitive / a non-array / items that are
 * null/primitives/missing-fields/garbage-base64). A bad attachment is SKIPPED,
 * never fatal: attachment capture must not be able to 500 the webhook (a 500
 * triggers a Resend retry storm and the reply-text ingest, which is atomic and
 * idempotent, must stay unaffected).
 *
 * SHAPE NOTE (verified against Resend docs, 2026-07): the documented inbound
 * `email.received` payload delivers attachments as METADATA ONLY (id, filename,
 * content_type, content_disposition, content_id) — the bytes require a separate
 * Attachments API call. But SOME Resend configurations/versions (and the shape
 * BillingClerk's inbound.ts already codes against, which includes text/html
 * INLINE) deliver a base64 `content` field inline. D2 captures the INLINE case:
 * an attachment with a usable base64 `content` (or `data`) field is persisted; a
 * metadata-only attachment (no inline bytes) is skipped — fetching it needs the
 * Attachments API + an API key, out of D2 scope. Either way ingest never breaks.
 *
 * @param raw the payload's `attachments` value (untrusted)
 */
export function parseAttachments(raw: unknown): ParsedAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedAttachment[] = [];
  for (const item of raw) {
    try {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const a = item as Record<string, unknown>;
      // Inline base64 lives under `content` (Resend) or `data` (some variants).
      const b64 = typeof a.content === "string" ? a.content : typeof a.data === "string" ? a.data : null;
      if (!b64 || b64.length === 0) continue; // metadata-only → nothing to store

      const contentType =
        typeof a.content_type === "string"
          ? a.content_type
          : typeof a.contentType === "string"
            ? a.contentType
            : "";
      // Mime whitelist BEFORE decoding — cheap reject, and we never store an
      // un-whitelisted type even if it carried bytes.
      if (!ATTACHMENT_MIME_WHITELIST.includes(contentType)) continue;

      // Decode. Buffer.from(<garbage>, "base64") never throws — it returns a
      // best-effort buffer (possibly empty for total garbage); an empty decode is
      // treated as "no usable bytes" and skipped.
      const bytes = Buffer.from(b64, "base64");
      if (bytes.length === 0) continue;
      if (bytes.length > MAX_ATTACHMENT_BYTES) continue; // oversized → skip, never 500

      const filename =
        typeof a.filename === "string" && a.filename.trim().length > 0
          ? a.filename
          : typeof a.name === "string" && a.name.trim().length > 0
            ? a.name
            : null;

      out.push({ filename, contentType, bytes });
    } catch {
      // A single malformed attachment is never fatal — skip it and keep going.
      continue;
    }
  }
  return out;
}

/** Read a header value case-insensitively from either the object- or array-shaped
 *  `headers` Resend may send. */
function headerValue(headers: InboundHeaders, name: string): unknown {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  if (Array.isArray(headers)) {
    const hit = headers.find((h) => typeof h?.name === "string" && h.name.toLowerCase() === lower);
    return hit?.value;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/** Coerce Resend's `from` (string or object) to a bare email address, lowercased. */
function extractFrom(from: InboundFrom): string {
  if (!from) return "";
  const raw = typeof from === "string" ? from : from.address || from.email || "";
  // "Name <addr@x.com>" → addr@x.com
  const angle = raw.match(/<([^>]+)>/);
  return (angle ? angle[1] : raw).trim().toLowerCase();
}

/**
 * Parse a Resend inbound `email.received` payload into the fields R1 needs.
 * Returns null when the event isn't a usable inbound email (wrong type, or no
 * provider message id to key idempotency on) — the route then 200s + drops.
 */
export function parseResendInbound(body: string): ParsedInboundEmail | null {
  let env: ResendInboundEnvelope;
  try {
    env = JSON.parse(body) as ResendInboundEnvelope;
  } catch {
    return null;
  }
  const data = env?.data;
  if (!data) return null;

  // Idempotency key: prefer the inbound Message-Id header, fall back to Resend's
  // own email/message id. Without ANY id we cannot dedupe → drop.
  const headerMsgId = normalizeMessageIds(headerValue(data.headers, "message-id"))[0];
  const providerMessageId = headerMsgId || data.message_id || data.email_id;
  if (!providerMessageId) return null;

  const text = typeof data.text === "string" && data.text.trim().length > 0
    ? data.text
    : typeof data.html === "string"
      ? stripHtml(data.html)
      : "";

  const inReplyTo = [
    ...normalizeMessageIds(headerValue(data.headers, "in-reply-to")),
    ...normalizeMessageIds(headerValue(data.headers, "references")),
  ];

  const toRaw = data.to;
  const to = Array.isArray(toRaw)
    ? toRaw.map((t) => String(t))
    : typeof toRaw === "string"
      ? [toRaw]
      : [];

  const createdAt = data.created_at || env.created_at;
  const receivedAt = createdAt ? new Date(createdAt) : new Date();

  return {
    providerMessageId: String(providerMessageId),
    from: extractFrom(data.from),
    to,
    subject: typeof data.subject === "string" ? data.subject : null,
    text,
    inReplyTo: Array.from(new Set(inReplyTo)),
    receivedAt: Number.isNaN(receivedAt.getTime()) ? new Date() : receivedAt,
    // D2: parse attachments defensively — never throws, so a malformed attachments
    // field can't stop the reply from parsing (text ingest stays intact).
    attachments: parseAttachments(data.attachments),
  };
}
