/**
 * Operator (dispatcher) push helper — R4. Mirrors notify-driver.ts's shape
 * exactly (best-effort, DELIBERATELY NEVER THROWS), but targets the org's
 * OPERATOR chat (DISPATCHER_CHAT_ID) on the OWNER bot (ensureBot(), the same
 * bot instance the billing cron's Telegram push and the agent-proposal inline
 * buttons already use — TELEGRAM_BOT_TOKEN), not the driver bot.
 *
 * The cron's own dispatcher push (src/app/api/cron/billing/route.ts) posts
 * raw JSON straight to the Telegram HTTP API rather than through grammY,
 * because it fires up to ~11 messages in a tight loop and wants direct control
 * over its own 429 retry_after handling. This is a single one-off message
 * outside that loop, so ensureBot().api.sendMessage (auto-retry-wrapped
 * already, see bot.ts) is the simpler, already-house-pattern call — the exact
 * mechanics notifyDriverAssigned uses for the driver bot.
 *
 * Unconfigured (no DISPATCHER_CHAT_ID or TELEGRAM_BOT_TOKEN) → feature
 * dormant, not an error: most local/dev/test environments have neither set.
 */
import { captureError } from "@/lib/observe";
import { ensureBot } from "@/lib/telegram/bot";
import { HTML } from "@/lib/telegram/format";

/**
 * Best-effort push of a single plain line to the org's operator chat. Call
 * AFTER any owning transaction has committed (never from inside a withOrg tx —
 * an external HTTP call must not hold a DB connection hostage on Telegram
 * latency, same discipline as notifyDriverAssigned).
 *
 * NEVER THROWS: unconfigured, a blocked bot, a network blip, or a deleted
 * chat all degrade to a silent skip / captured error. The caller (a webhook
 * handler) must get a normal response whether or not this push lands.
 */
export async function notifyOperator(text: string): Promise<void> {
  const chatId = process.env.DISPATCHER_CHAT_ID;
  if (!chatId || !process.env.TELEGRAM_BOT_TOKEN) return; // feature dormant, not an error
  try {
    const bot = await ensureBot();
    await bot.api.sendMessage(chatId, text, HTML);
  } catch (error) {
    captureError(error, { scope: "telegram.notifyOperator" });
  }
}
