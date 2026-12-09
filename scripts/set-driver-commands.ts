/**
 * Register the DRIVER bot's command menu with Telegram (S1b). Idempotent — run
 * after deploy and whenever DRIVER_BOT_COMMANDS changes:
 *
 *   npm run set-driver-commands
 *
 * Reads TELEGRAM_DRIVER_BOT_TOKEN from the environment. The command list is the
 * single source of truth in src/lib/telegram/driver-bot.ts (DRIVER_BOT_COMMANDS).
 */
import "dotenv/config";
import { DRIVER_BOT_COMMANDS } from "../src/lib/telegram/driver-bot";

const token = process.env.TELEGRAM_DRIVER_BOT_TOKEN;

async function main() {
  if (!token) throw new Error("TELEGRAM_DRIVER_BOT_TOKEN is required");

  const res = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commands: DRIVER_BOT_COMMANDS }),
  });
  console.log("setMyCommands:", await res.json());

  const info = await fetch(`https://api.telegram.org/bot${token}/getMyCommands`).then((r) => r.json());
  console.log("getMyCommands:", info.result);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
