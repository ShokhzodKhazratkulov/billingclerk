/**
 * One-time idempotent webhook registration. Points Telegram at the deployed
 * /api/telegram route with the native secret token. Run at cutover and whenever
 * the URL or secret changes:
 *
 *   WEBHOOK_URL=https://billing-clerk.vercel.app npm run set-webhook
 *
 * Reads TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET from the environment.
 * Pass --delete to remove the webhook (rollback to polling).
 */
import "dotenv/config";

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const base = process.env.WEBHOOK_URL;

async function main() {
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");

  if (process.argv.includes("--delete")) {
    const res = await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, { method: "POST" });
    console.log("deleteWebhook:", await res.json());
    return;
  }

  if (!secret) throw new Error("TELEGRAM_WEBHOOK_SECRET is required");
  if (!base) throw new Error("WEBHOOK_URL is required (e.g. https://billing-clerk.vercel.app)");

  const url = `${base.replace(/\/$/, "")}/api/telegram`;
  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url,
      secret_token: secret,
      // callback_query is required for the /overdue inline buttons (QW3) to be
      // delivered — without it Telegram silently drops button taps.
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
