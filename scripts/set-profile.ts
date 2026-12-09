/**
 * Register the bot's profile texts with Telegram. Idempotent — run once and
 * whenever the copy changes:
 *
 *   npm run set-profile
 *
 * Fixes a live defect: the bot's description was BotFather leftover junk
 * ("How to change bot username") and the short description was empty — that
 * junk is the first thing a new user sees on the empty-chat screen.
 *
 * - description: shown on the empty chat screen before /start (max 512 chars)
 * - short_description: shown on the bot's profile page + share previews (max 120)
 *
 * Reads TELEGRAM_BOT_TOKEN from the environment.
 */
import "dotenv/config";

const token = process.env.TELEGRAM_BOT_TOKEN;

const DESCRIPTION =
  "Your car-haul billing copilot. Forward a rate con (photo or file) and I put the load on your ledger. " +
  "Ask in plain English — \"what's unbilled\", \"who owes me\", \"mark load 4412 delivered\" — " +
  "or use /today, /overdue and /invoice to keep cash moving.";

const SHORT_DESCRIPTION = "Car-haul billing copilot: rate cons in, invoices and AR chasing out.";

async function call(method: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  console.log(`${method}:`, await res.json());
}

async function main() {
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");
  await call("setMyDescription", { description: DESCRIPTION });
  await call("setMyShortDescription", { short_description: SHORT_DESCRIPTION });
  await call("getMyDescription", {});
  await call("getMyShortDescription", {});
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
