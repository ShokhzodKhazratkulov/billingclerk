/**
 * Next.js instrumentation hook — initializes Sentry on the server and edge
 * runtimes. Sentry stays DORMANT until SENTRY_DSN is set in the environment, so
 * this is safe to ship before the DSN exists: no DSN means init is a no-op and
 * captureException silently does nothing. Set SENTRY_DSN on Vercel to turn it
 * on (no code change, no redeploy logic — just the env var + a redeploy).
 */
import * as Sentry from "@sentry/nextjs";
import {
  dropSensitiveOutboundBreadcrumb,
  redactSensitiveOutboundSpan,
} from "@/lib/sentry-sanitizers";

export async function register() {
  const dsn = process.env.SENTRY_DSN;
  if (dsn) {
    Sentry.init({
      dsn,
      // NEVER fall back to NODE_ENV here: it is "production" in ANY `next build`
      // (including local ones), which would mis-tag local events as production.
      // Off-Vercel = development, full stop.
      environment: process.env.VERCEL_ENV ?? "development",
      // Trace a sample of requests; tune up if you need more performance data.
      tracesSampleRate: 0.1,
      beforeSendSpan: redactSensitiveOutboundSpan,
      beforeBreadcrumb: dropSensitiveOutboundBreadcrumb,
      // Don't send default PII; this is an internal AR tool but stay conservative.
      sendDefaultPii: false,
    });
  }

  // Environment validation runs on the Node.js runtime only. The live database
  // role assertion intentionally does NOT run at boot: production measurements
  // proved that one transient Neon handshake here poisons the whole function
  // instance. src/lib/db.ts now performs the same fail-closed assertion directly
  // before the first real Prisma operation, memoizing only a successful live
  // answer so a later request can recover from a transient connection failure.
  // NOTE the real failure mode (measured): a throw here does NOT exit the
  // process — Next logs "Failed to prepare server" and every request 500s
  // with the message in the logs. That is fail-CLOSED (no request is ever
  // served with inert RLS / bad env), which is the point of a last-resort
  // runtime guard. The gate that actually stops a bad deploy shipping is
  // scripts/assert-rls-role.mjs, run at BUILD time by `npm run build`.
  try {
    if (process.env.NEXT_RUNTIME === "nodejs") {
      const { validateEnv } = await import("./lib/env");
      validateEnv();

    }
  } catch (error) {
    // Sentry used to initialize AFTER the boot guards, so the exact failures
    // that prevented an instance from starting were invisible there and lived
    // only in Vercel logs. Initialize first, capture, flush briefly, then rethrow:
    // observability improves while the security guard remains fail-closed.
    if (dsn) {
      try {
        Sentry.captureException(error, { tags: { scope: "instrumentation.boot" } });
        await Sentry.flush(2_000);
      } catch {
        // Observability must never replace the original actionable boot error.
      }
    }
    throw error;
  }
}

// Surface React Server Component / nested request errors to Sentry too.
export const onRequestError = Sentry.captureRequestError;
