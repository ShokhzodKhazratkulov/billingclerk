/**
 * One-time idempotent webhook registration for the DRIVER bot (S1b). Points
 * Telegram at the deployed /api/telegram/driver route with the driver bot's OWN
 * native secret token. Run at cutover and whenever the URL or secret changes:
 *
 *   WEBHOOK_URL=https://billing-clerk.vercel.app npm run set-driver-webhook
 *
 * Reads TELEGRAM_DRIVER_BOT_TOKEN and TELEGRAM_DRIVER_WEBHOOK_SECRET from the
 * environment (both are the driver bot's OWN — distinct from the owner bot's
 * TELEGRAM_BOT_TOKEN / TELEGRAM_WEBHOOK_SECRET). Pass --delete to remove it.
 *
 * IMPORTANT: run this only AFTER /api/telegram/driver has deployed — pointing
 * Telegram at a 404 route would drop every driver update.
 */
import "dotenv/config";

const token = process.env.TELEGRAM_DRIVER_BOT_TOKEN;
const secret = process.env.TELEGRAM_DRIVER_WEBHOOK_SECRET;
const base = process.env.WEBHOOK_URL;

async function main() {
  if (!token) throw new Error("TELEGRAM_DRIVER_BOT_TOKEN is required");

  if (process.argv.includes("--delete")) {
    const res = await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, { method: "POST" });
    console.log("deleteWebhook:", await res.json());
    return;
  }

  if (!secret) throw new Error("TELEGRAM_DRIVER_WEBHOOK_SECRET is required");
  if (!base) throw new Error("WEBHOOK_URL is required (e.g. https://billing-clerk.vercel.app)");

  const url = `${base.replace(/\/$/, "")}/api/telegram/driver`;
  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url,
      secret_token: secret,
      // callback_query is delivered so the app-nudge on a stray button tap works.
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: true,
    }),
  });
  console.log("setWebhook:", await res.json());

  const info = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`).then((r) => r.json());
  console.log("getWebhookInfo:", info.result);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
