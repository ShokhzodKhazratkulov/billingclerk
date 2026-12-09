/**
 * Register the bot's command menu with Telegram (the list shown when a user
 * types "/" or taps the menu button). Idempotent — run after deploy and
 * whenever BOT_COMMANDS changes:
 *
 *   npm run set-commands
 *
 * Reads TELEGRAM_BOT_TOKEN from the environment. The command list is the single
 * source of truth in src/lib/telegram/bot.ts (BOT_COMMANDS).
 */
import "dotenv/config";
import { BOT_COMMANDS } from "../src/lib/telegram/bot";

const token = process.env.TELEGRAM_BOT_TOKEN;

async function main() {
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");

  const res = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commands: BOT_COMMANDS }),
  });
  console.log("setMyCommands:", await res.json());

  const info = await fetch(`https://api.telegram.org/bot${token}/getMyCommands`).then((r) => r.json());
  console.log("getMyCommands:", info.result);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
