/**
 * Client-side Sentry init (Next 15.3+ `instrumentation-client` convention —
 * runs after the HTML loads, before hydration). Mirrors the server init in
 * src/instrumentation.ts: dormant until the DSN env var exists, so shipping
 * this is a no-op until NEXT_PUBLIC_SENTRY_DSN is set on Vercel.
 *
 * NEXT_PUBLIC_ prefix is required — the server's SENTRY_DSN never reaches the
 * browser bundle. A Sentry DSN is a public ingest key, not a secret; set
 * NEXT_PUBLIC_SENTRY_DSN to the same value.
 *
 * environment MUST come from NEXT_PUBLIC_VERCEL_ENV (Vercel sets it to
 * production/preview/development), never NODE_ENV — NODE_ENV is "production"
 * in ANY `next build`, including local ones, which would mis-tag events.
 */
import * as Sentry from "@sentry/nextjs";
import {
  dropSensitiveOutboundBreadcrumb,
  redactSensitiveOutboundSpan,
} from "@/lib/sentry-sanitizers";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? "development",
    // Sample traces lightly; errors are always sent.
    tracesSampleRate: 0.1,
    beforeSendSpan: redactSensitiveOutboundSpan,
    beforeBreadcrumb: dropSensitiveOutboundBreadcrumb,
    // Internal AR tool, but stay conservative — no default PII.
    sendDefaultPii: false,
  });
}

// App Router navigation instrumentation (breadcrumbs + navigation spans).
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
