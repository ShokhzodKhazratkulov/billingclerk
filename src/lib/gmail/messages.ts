/**
 * Gmail labels, thread reads, and send transport.
 *
 * Incoming HTML is projected through a strict server sanitizer before it can be
 * returned to the browser. Text remains the fallback and the only AI input.
 */
import "server-only";
import { gmailFetch } from "@/lib/gmail/client";
import { captureError } from "@/lib/observe";
import {
  incomingGmailHtmlToText,
  sanitizeIncomingGmailHtml,
} from "@/lib/gmail/incoming-html";
import {
  GMAIL_CATEGORY_LABELS,
  type GmailAttachmentSummary,
  type GmailCategory,
  type GmailLabelSummary,
  type GmailMessageDetail,
  type GmailThreadDetail,
  type GmailThreadPage,
  type GmailThreadSummary,
} from "@/lib/gmail/types";

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailBody {
  attachmentId?: string;
  size?: number;
  data?: string;
}

interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: GmailBody;
  parts?: GmailPart[];
}

export interface GmailApiMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  payload?: GmailPart;
}

interface GmailApiThread {
  id: string;
  historyId?: string;
  messages?: GmailApiMessage[];
}

interface GmailApiLabel {
  id: string;
  name: string;
  type?: "system" | "user";
  messagesTotal?: number;
  messagesUnread?: number;
}

interface GmailApiLabelList {
  labels?: GmailApiLabel[];
}

interface GmailApiThreadList {
  threads?: { id: string; historyId?: string; snippet?: string }[];
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

const MAX_MIME_DEPTH = 30;
const MAX_MIME_PARTS = 500;
const MAX_DISPLAY_BODY_TEXT_CHARS = 100_000;
const MAX_DISPLAY_BODY_HTML_CHARS = 100_000;
const MAX_CLASSIFICATION_BODY_TEXT_CHARS = 12_000;
const MAX_HEADER_CHARS = 4_000;
const MAX_ATTACHMENT_NAME_CHARS = 255;
const MAX_MIME_TYPE_CHARS = 200;
const MAX_ATTACHMENTS_PER_MESSAGE = 50;
const MAX_THREAD_MESSAGES = 50;
const MAX_THREAD_BODY_TEXT_BYTES = 500_000;
const MAX_THREAD_BODY_HTML_CHARS = 500_000;
export const GMAIL_THREAD_DETAIL_CONCURRENCY = 5;

function walkGmailParts(
  part: GmailPart | undefined,
  visitor: (node: GmailPart) => void
): void {
  if (!part) return;
  let visited = 0;
  const visit = (node: GmailPart, depth: number) => {
    if (depth > MAX_MIME_DEPTH || visited >= MAX_MIME_PARTS) return;
    visited += 1;
    visitor(node);
    for (const child of node.parts ?? []) {
      if (visited >= MAX_MIME_PARTS) break;
      visit(child, depth + 1);
    }
  };
  visit(part, 0);
}

function header(part: GmailPart | undefined, name: string): string {
  const wanted = name.toLowerCase();
  return (
    part?.headers?.find((item) => item.name?.toLowerCase() === wanted)?.value ??
    ""
  ).slice(0, MAX_HEADER_CHARS);
}

function decodeBody(data: string | undefined, maxChars: number): string {
  if (!data || maxChars <= 0) return "";
  try {
    // Four encoded characters represent at most three bytes. Bound before
    // allocating the decoded Buffer, then cap again at the string boundary.
    const maxEncodedChars = Math.ceil((maxChars * 4) / 3) + 4;
    return Buffer.from(data.slice(0, maxEncodedChars), "base64url")
      .toString("utf8")
      .slice(0, maxChars);
  } catch {
    return "";
  }
}

interface GmailBodyProjection {
  text: string;
  html: string | null;
}

function bodyProjection(
  part: GmailPart | undefined,
  maxTextChars = MAX_DISPLAY_BODY_TEXT_CHARS,
  maxHtmlChars = MAX_DISPLAY_BODY_HTML_CHARS
): GmailBodyProjection {
  if (!part) return { text: "", html: null };
  const plain: string[] = [];
  const html: string[] = [];
  let plainChars = 0;
  let htmlChars = 0;
  const htmlSourceLimit = Math.max(maxTextChars, maxHtmlChars);

  walkGmailParts(part, (node) => {
    const mime = (node.mimeType ?? "").toLowerCase();
    const contentDisposition = header(node, "Content-Disposition").toLowerCase();
    const isAttachment =
      Boolean(node.filename?.trim()) ||
      /^attachment(?:;|$)/.test(contentDisposition.trim());
    if (
      (mime === "text/plain" || mime === "text/html") &&
      !isAttachment &&
      !node.body?.attachmentId &&
      node.body?.data
    ) {
      const used = mime === "text/plain" ? plainChars : htmlChars;
      const limit =
        mime === "text/plain" ? maxTextChars : htmlSourceLimit;
      const value = decodeBody(node.body.data, limit - used).trim();
      if (value && mime === "text/plain") {
        plain.push(value);
        plainChars += value.length;
      } else if (value && mime === "text/html") {
        html.push(value);
        htmlChars += value.length;
      }
    }
  });

  const safeHtml =
    html.length > 0
      ? sanitizeIncomingGmailHtml(
          html.join("<hr>"),
          Math.max(maxTextChars, maxHtmlChars)
        )
      : "";
  const text =
    plain.length > 0
      ? plain.join("\n\n").trim().slice(0, maxTextChars)
      : incomingGmailHtmlToText(safeHtml, maxTextChars);

  return {
    text,
    html:
      maxHtmlChars > 0 && safeHtml
        ? sanitizeIncomingGmailHtml(safeHtml, maxHtmlChars)
        : null,
  };
}

function bodyText(
  part: GmailPart | undefined,
  maxChars = MAX_DISPLAY_BODY_TEXT_CHARS
): string {
  return bodyProjection(part, maxChars, 0).text;
}

function attachments(part: GmailPart | undefined): GmailAttachmentSummary[] {
  const rows: GmailAttachmentSummary[] = [];
  walkGmailParts(part, (node) => {
    if (rows.length >= MAX_ATTACHMENTS_PER_MESSAGE) return;
    const attachmentId = node.body?.attachmentId;
    if (attachmentId) {
      rows.push({
        id: attachmentId,
        filename:
          node.filename?.trim().slice(0, MAX_ATTACHMENT_NAME_CHARS) ||
          "attachment",
        mimeType:
          node.mimeType?.trim().slice(0, MAX_MIME_TYPE_CHARS) ||
          "application/octet-stream",
        sizeBytes:
          typeof node.body?.size === "number" &&
          Number.isFinite(node.body.size)
            ? Math.max(0, node.body.size)
            : 0,
      });
    }
  });
  return rows;
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;

  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, middle), "utf8") <= maxBytes) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  let end = low;
  if (
    end > 0 &&
    /[\uD800-\uDBFF]/.test(value.charAt(end - 1)) &&
    /[\uDC00-\uDFFF]/.test(value.charAt(end))
  ) {
    end -= 1;
  }
  return value.slice(0, end);
}

function messageDate(message: GmailApiMessage): string | null {
  const millis = Number.parseInt(message.internalDate ?? "", 10);
  if (Number.isFinite(millis) && millis > 0) {
    const date = new Date(millis);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  const raw = header(message.payload, "Date");
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export async function listGmailLabels(
  orgId: string,
  connectionId: string
): Promise<GmailLabelSummary[]> {
  const result = await gmailFetch<GmailApiLabelList>(
    orgId,
    connectionId,
    "/labels"
  );
  return (result.labels ?? [])
    .filter((label): label is GmailApiLabel & { id: string; name: string } =>
      Boolean(label.id && label.name)
    )
    .map((label) => ({
      id: label.id,
      name: label.name,
      type: (label.type === "user" ? "user" : "system") as "user" | "system",
      messagesTotal: Math.max(0, label.messagesTotal ?? 0),
      messagesUnread: Math.max(0, label.messagesUnread ?? 0),
    }))
    .toSorted((a, b) => {
      if (a.type !== b.type) return a.type === "system" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

function categoryByLabelId(
  labels: GmailLabelSummary[]
): Map<string, GmailCategory> {
  const byName = new Map(
    Object.entries(GMAIL_CATEGORY_LABELS).map(([category, name]) => [
      name,
      category as GmailCategory,
    ])
  );
  const result = new Map<string, GmailCategory>();
  for (const label of labels) {
    const category = byName.get(label.name);
    if (category) result.set(label.id, category);
  }
  return result;
}

function metadataParams(): URLSearchParams {
  const params = new URLSearchParams({ format: "metadata" });
  for (const name of ["Subject", "From", "Date"]) {
    params.append("metadataHeaders", name);
  }
  return params;
}

export async function listGmailThreads(args: {
  orgId: string;
  connectionId: string;
  labelId?: string;
  query?: string;
  pageToken?: string;
}): Promise<GmailThreadPage> {
  const params = new URLSearchParams({ maxResults: "25" });
  if (args.labelId) params.set("labelIds", args.labelId);
  if (args.labelId === "TRASH" || args.labelId === "SPAM") {
    params.set("includeSpamTrash", "true");
  }
  if (args.query) params.set("q", args.query);
  if (args.pageToken) params.set("pageToken", args.pageToken);

  const [page, labels] = await Promise.all([
    gmailFetch<GmailApiThreadList>(
      args.orgId,
      args.connectionId,
      `/threads?${params.toString()}`
    ),
    listGmailLabels(args.orgId, args.connectionId),
  ]);
  const refs = page.threads ?? [];
  // threads.list omits the message headers needed by the list UI. Bound the
  // required thread.get fan-out so one refresh cannot hit Gmail's per-user
  // concurrent-request limit.
  const details: GmailApiThread[] = [];
  const detailFailures: unknown[] = [];
  for (
    let offset = 0;
    offset < refs.length;
    offset += GMAIL_THREAD_DETAIL_CONCURRENCY
  ) {
    const settled = await Promise.allSettled(
      refs
        .slice(offset, offset + GMAIL_THREAD_DETAIL_CONCURRENCY)
        .map((item) =>
          gmailFetch<GmailApiThread>(
            args.orgId,
            args.connectionId,
            `/threads/${encodeURIComponent(item.id)}?${metadataParams().toString()}`
          )
        )
    );
    for (const result of settled) {
      if (result.status === "fulfilled") details.push(result.value);
      else detailFailures.push(result.reason);
    }
  }
  if (details.length === 0 && detailFailures.length > 0) {
    throw detailFailures[0];
  }
  if (detailFailures.length > 0) {
    captureError(
      detailFailures[0],
      {
        scope: "gmail.messages.list.partial",
        extra: {
          orgId: args.orgId,
          connectionId: args.connectionId,
          failedThreadCount: detailFailures.length,
          totalThreadCount: refs.length,
        },
      }
    );
  }
  const categoryLabels = categoryByLabelId(labels);

  const threads: GmailThreadSummary[] = details.map((thread) => {
    const messages = thread.messages ?? [];
    const latest = messages.at(-1);
    const first = messages[0] ?? latest;
    const labelIds = [...new Set(messages.flatMap((message) => message.labelIds ?? []))];
    const category =
      labelIds.map((id) => categoryLabels.get(id)).find(Boolean) ?? null;
    return {
      id: thread.id,
      subject: header(first?.payload, "Subject") || "(no subject)",
      from: header(latest?.payload, "From") || "Unknown sender",
      snippet: latest?.snippet?.trim() || "",
      date: latest ? messageDate(latest) : null,
      labelIds,
      messageCount: messages.length,
      unread: labelIds.includes("UNREAD"),
      category,
    };
  });

  return {
    threads,
    nextPageToken: page.nextPageToken ?? null,
    resultSizeEstimate: Math.max(0, page.resultSizeEstimate ?? threads.length),
    failedThreadCount: detailFailures.length,
  };
}

export async function getGmailThread(
  orgId: string,
  connectionId: string,
  threadId: string
): Promise<GmailThreadDetail> {
  const thread = await gmailFetch<GmailApiThread>(
    orgId,
    connectionId,
    `/threads/${encodeURIComponent(threadId)}?format=full`
  );
  const sourceMessages = thread.messages ?? [];
  const omittedMessageCount = Math.max(
    0,
    sourceMessages.length - MAX_THREAD_MESSAGES
  );
  const selected = sourceMessages.slice(-MAX_THREAD_MESSAGES);
  let remainingBodyBytes = MAX_THREAD_BODY_TEXT_BYTES;
  let remainingHtmlChars = MAX_THREAD_BODY_HTML_CHARS;
  let truncated = omittedMessageCount > 0;

  // Allocate the aggregate body budget newest-first so the current conversation
  // remains useful even when an old quoted reply is exceptionally large.
  const messages = selected
    .toReversed()
    .map((message): GmailMessageDetail => {
      const bodyCharLimit = Math.min(
        MAX_DISPLAY_BODY_TEXT_CHARS,
        remainingBodyBytes
      );
      const projected =
        remainingBodyBytes > 0
          ? bodyProjection(
              message.payload,
              bodyCharLimit,
              Math.min(MAX_DISPLAY_BODY_HTML_CHARS, remainingHtmlChars)
            )
          : { text: "", html: null };
      const boundedBody = truncateUtf8(projected.text, remainingBodyBytes);
      const bodyBytes = Buffer.byteLength(boundedBody, "utf8");
      if (
        boundedBody !== projected.text ||
        (bodyCharLimit > 0 && projected.text.length === bodyCharLimit) ||
        remainingBodyBytes === 0
      ) {
        truncated = true;
      }
      remainingBodyBytes = Math.max(0, remainingBodyBytes - bodyBytes);
      if (projected.html) {
        remainingHtmlChars = Math.max(
          0,
          remainingHtmlChars - projected.html.length
        );
      }

      return {
        id: message.id,
        threadId: message.threadId,
        from: header(message.payload, "From"),
        replyTo: header(message.payload, "Reply-To") || null,
        to: header(message.payload, "To"),
        cc: header(message.payload, "Cc"),
        subject: header(message.payload, "Subject") || "(no subject)",
        date: messageDate(message),
        messageId: header(message.payload, "Message-ID") || null,
        references: header(message.payload, "References") || null,
        bodyText: boundedBody,
        bodyHtml: projected.html,
        labelIds: (message.labelIds ?? []).slice(0, 100),
        attachments: attachments(message.payload),
        readBy: [],
      };
    })
    .reverse();
  return {
    id: thread.id,
    messages,
    truncated,
    omittedMessageCount,
  };
}

export async function getGmailMessageForClassification(
  orgId: string,
  connectionId: string,
  messageId: string
): Promise<{
  id: string;
  threadId: string;
  subject: string;
  from: string;
  bodyText: string;
  labelIds: string[];
}> {
  const message = await gmailFetch<GmailApiMessage>(
    orgId,
    connectionId,
    `/messages/${encodeURIComponent(messageId)}?format=full`
  );
  return {
    id: message.id,
    threadId: message.threadId,
    subject: header(message.payload, "Subject") || "(no subject)",
    from: header(message.payload, "From") || "Unknown sender",
    bodyText: bodyText(message.payload, MAX_CLASSIFICATION_BODY_TEXT_CHARS),
    labelIds: [...new Set(message.labelIds ?? [])].slice(0, 1_000),
  };
}
