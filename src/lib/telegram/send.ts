/**
 * Shared bot send helpers — used by the slash-command handlers (bot.ts) and
 * the NL-intent executor (intents.ts) so both surfaces send identically.
 */
import type { InlineKeyboard } from "grammy";
import { captureError } from "@/lib/observe";
import { HTML, chunkText } from "@/lib/telegram/format";
import type { OrgContext } from "@/lib/telegram/org-context";

/** Reply with an HTML report, split into ≤4096-char messages (Telegram hard cap —
 *  an oversize send is a 400 and NOTHING arrives; chunking degrades gracefully). */
export async function replyChunked(ctx: OrgContext, text: string): Promise<void> {
  for (const chunk of chunkText(text)) await ctx.reply(chunk, HTML);
}

/**
 * Prefer a Bot API 10.1 rich message (real tables); fall back to the plain
 * chunked HTML render if the rich send is rejected (rich limits — 500 blocks /
 * 32768 chars — or an API/client regression). The report must ALWAYS arrive:
 * a failed upgrade never costs the dispatcher the data. An inline keyboard
 * (row actions / pagination) rides whichever variant goes out — on the plain
 * path it attaches to the LAST chunk so the buttons sit under the full report.
 */
export async function replyRichOrPlain(
  ctx: OrgContext,
  richHtml: string,
  plainText: string,
  keyboard?: InlineKeyboard
): Promise<void> {
  try {
    await ctx.replyWithRichMessage({ html: richHtml }, keyboard ? { reply_markup: keyboard } : undefined);
  } catch (e) {
    captureError(e, { scope: "telegram.richMessage", extra: { length: richHtml.length } });
    const chunks = chunkText(plainText);
    for (let i = 0; i < chunks.length; i++) {
      await ctx.reply(chunks[i], i === chunks.length - 1 && keyboard ? { ...HTML, reply_markup: keyboard } : HTML);
    }
  }
}

/**
 * Ephemeral "working…" preview (sendRichMessageDraft) so the chat shows life
 * during the NL/voice pipeline (STT + intent extraction can take seconds).
 * Drafts are 30-second previews that vanish when the real message lands.
 * Best-effort by design: a draft failure must never cost the actual reply.
 */
export async function sendWorkingDraft(ctx: OrgContext, note = "⏳ Working on it…"): Promise<void> {
  try {
    await ctx.replyWithRichMessageDraft({ html: `<p><i>${note}</i></p>` });
  } catch {
    // Old client/API — silently skip; the real reply follows either way.
  }
}
