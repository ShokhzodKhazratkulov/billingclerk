/**
 * Boot-time environment validation. Called once from src/instrumentation.ts
 * register() on the Node.js runtime — NOT at build time and NOT in the browser.
 * Fails fast with a message naming the missing/invalid variable instead of
 * letting a misconfigured deploy 500 deep inside a request handler.
 *
 * Policy: hard-require only what the app cannot function without at all
 * (DATABASE_URL, BETTER_AUTH_SECRET). Feature groups that are DORMANT by design
 * when unset (Telegram, QBO, R2, Sentry, Resend — each documents its own
 * fail-closed/dormant behavior) are warned about in production, never fatal.
 */
import { z } from "zod";

const requiredSchema = z.object({
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "must be a postgres:// connection URL"),
  BETTER_AUTH_SECRET: z
    .string()
    .min(16, "must be at least 16 chars (generate: openssl rand -base64 32)"),
});

/** Unset in production = the feature is silently dormant or broken. Warn, don't die. */
const PROD_WARN_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  // Dedicated restricted-scope Gmail OAuth app + token-encryption key. Separate
  // from Sign in with Google so ordinary login never requests mailbox access.
  "GMAIL_OAUTH_CLIENT_ID",
  "GMAIL_OAUTH_CLIENT_SECRET",
  "GMAIL_TOKEN_ENCRYPTION_KEY",
  "GMAIL_PUBSUB_TOPIC",
  "GMAIL_PUBSUB_SUBSCRIPTION",
  "GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL",
  // Canonical public origin for Gmail OAuth redirects and Pub/Sub OIDC
  // audience verification. BETTER_AUTH_URL is intentionally not substituted.
  "APP_URL",
  // Owner bot (src/lib/telegram/bot.ts) webhook secret — verifies /api/telegram.
  "TELEGRAM_WEBHOOK_SECRET",
  // Driver TMA (S1b): the DEDICATED driver bot (@drivercopilot_bot) token. Signs
  // the Mini App's initData (validated in require-tma.ts) and powers the driver
  // webhook (/api/telegram/driver) + the "Send to driver" DM helper. Unset →
  // the driver surface is dormant: the driver webhook init throws (caught,
  // always-200) and /api/tma/* fails closed with 503. Never falls back to the
  // owner TELEGRAM_BOT_TOKEN.
  "TELEGRAM_DRIVER_BOT_TOKEN",
  // Driver bot's OWN webhook secret (distinct from TELEGRAM_WEBHOOK_SECRET) —
  // verifies /api/telegram/driver via a timing-safe compare. Unset → the driver
  // webhook fails closed (500, refuses every driver update). Two bots keep two
  // independent secrets so rotating/leaking one never compromises the other.
  "TELEGRAM_DRIVER_WEBHOOK_SECRET",
  // QuickBooks Online (src/lib/qbo/client.ts). The Intuit Developer *app* OAuth
  // credentials, shared across all tenants (per-org tokens/realm live in OrgConfig).
  // Both unset → isQboConfigured() is false and the ENTIRE QBO surface is dormant:
  // the sync-qbo cron returns {skipped:true} with no DB scan, the connect/callback
  // routes short-circuit, and the post-finalize invoice/Bill push hooks no-op. The
  // app behaves exactly as before, mirroring how Sentry stays dormant without a DSN.
  "QBO_CLIENT_ID",
  "QBO_CLIENT_SECRET",
  // Selects the QBO Accounting API base URL: "production" → live company data;
  // anything else (incl. unset) → the Intuit SANDBOX (the safe default). Warned so
  // a prod deploy still pointing at sandbox is visible in the boot log — an unset
  // value silently keeps every push/read-back against sandbox, never live books.
  "QBO_ENVIRONMENT",
  // One pinned OpenRouter/Gemini boundary reads rate confirmations and scanned
  // payment documents. Unset keeps ingestion available but forces manual review.
  "OPENROUTER_API_KEY",
  "SENTRY_DSN",
  "RESEND_API_KEY",
  // Required for real production delivery. The mail helper fails closed when it
  // is absent because Resend's onboarding sender is testing-only and rejects
  // arbitrary driver/broker recipients. It remains a warning here so unrelated
  // TMS operations can boot while the email feature is explicitly unavailable.
  "RESEND_FROM",
  // Driver TMA (S1). Optional/dormant when unset:
  //  - TELEGRAM_DRIVER_BOT_USERNAME: the DRIVER bot's username (no @,
  //    =drivercopilot_bot) used to build driver-invite deep links
  //    `t.me/<username>?start=drv_<token>` (invite route) and the direct-link
  //    Mini App `t.me/<username>/<shortname>?startapp=` (send-driver). Unset →
  //    the invite mint route returns 503 (a clear "not configured" error, never
  //    a broken link).
  //  - TELEGRAM_APP_SHORTNAME: the @BotFather Mini-App short name (on the DRIVER
  //    bot) for direct `t.me/<username>/<shortname>` links (optional in v1;
  //    deep-link start is the primary path). Warned only so a half-configured
  //    deploy is visible.
  //  - TELEGRAM_BOT_USERNAME: the OWNER bot's username (no @). Retained for
  //    owner-bot tooling/links; no longer used to build driver invites.
  "TELEGRAM_DRIVER_BOT_USERNAME",
  "TELEGRAM_BOT_USERNAME",
  "TELEGRAM_APP_SHORTNAME",
] as const;

export function validateEnv(): void {
  const parsed = requiredSchema.safeParse(process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`[env] Boot aborted — invalid environment:\n${detail}`);
  }

  if (process.env.VERCEL_ENV === "production") {
    for (const key of PROD_WARN_KEYS) {
      if (!process.env[key]) {
        console.warn(
          `[env] WARNING: ${key} is unset in production — its feature is dormant until set.`
        );
      }
    }
    // cron-job.org is the sole scheduler; a missing key makes every cron 401.
    if (!process.env.CRON_JOB_KEY) {
      console.warn(
        "[env] WARNING: CRON_JOB_KEY is unset — all cron endpoints will reject every invocation."
      );
    }
  }
}
