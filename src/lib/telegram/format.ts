/**
 * Telegram HTML formatting helpers — ZERO server imports (safe from any module).
 *
 * Why HTML, not Markdown: the bot previously sent parse_mode "Markdown" with
 * raw dynamic values interpolated. A broker named "A_B Logistics" (or any
 * value containing * _ [ `) makes Telegram reject the WHOLE message with
 * 400 "can't parse entities" — the report silently never arrives. HTML needs
 * only & < > escaped, so esc() makes any dynamic value safe.
 *
 * Rule for every Telegram send:
 *  - static markup uses <b>/<i> tags, dynamic values go through esc()
 *  - sends with no markup at all stay plain (no parse_mode, no escaping)
 */

/** Send options for HTML-formatted messages (replaces the old Markdown const). */
export const HTML = { parse_mode: "HTML" as const };

/** Escape a dynamic value for a parse_mode:"HTML" Telegram message. */
export function esc(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Telegram rejects messages over 4096 chars (400, nothing delivered). Split on
 * line boundaries under a safety margin; a single pathological line is
 * hard-split rather than dropped. Never splits inside an HTML entity/tag in
 * practice because our lines are short — the hard-split path is a last resort
 * for inputs that should not occur.
 */
export const TELEGRAM_TEXT_LIMIT = 4096;
const CHUNK_MAX = 3800; // margin under the hard limit

/**
 * Rich-message (Bot API 10.1 sendRichMessage) HTML table. Cells are RAW values
 * — escaped here. Rich messages allow ≤500 blocks (every table row is one) and
 * ≤20 columns; callers cap their row count (RICH_TABLE_MAX_ROWS) and fall back
 * to a plain chunked send when the API rejects the message.
 *
 * The cap is a CHAT-READABILITY cap, not the API ceiling (500 blocks): a chat
 * report is a glanceable summary — the full list lives on the dashboard, and
 * every report already leads with the true total + row count. Owner smoke
 * 2026-07-06: a 100-row table in Telegram is a data dump nobody scrolls.
 */
export const RICH_TABLE_MAX_ROWS = 15;

/** Cell alignment per column; money and dates read right-aligned. */
export type ColAlign = "left" | "center" | "right";

// Preserve the established Telegram import surface while sharing one canonical
// origin with MCP deep links and OAuth resource metadata.
export { appUrl } from "@/lib/app-url";

export function richTableHtml(headers: string[], rows: unknown[][], aligns?: ColAlign[]): string {
  const attr = (i: number) => (aligns?.[i] && aligns[i] !== "left" ? ` align="${aligns[i]}"` : "");
  const head = `<tr>${headers.map((h, i) => `<th${attr(i)}>${esc(h)}</th>`).join("")}</tr>`;
  const body = rows
    .map((r) => `<tr>${r.map((c, i) => `<td${attr(i)}>${esc(c)}</td>`).join("")}</tr>`)
    .join("");
  // bordered+striped: Telegram renders a bare <table> without gridlines —
  // these attributes are what make it read as a real table in the client.
  return `<table bordered striped>${head}${body}</table>`;
}

export function chunkText(text: string, max: number = CHUNK_MAX): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    // A single oversize line: flush what we have, then hard-split the line.
    if (line.length > max) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      for (let i = 0; i < line.length; i += max) chunks.push(line.slice(i, i + max));
      continue;
    }
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > max) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
