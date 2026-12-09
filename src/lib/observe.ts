/**
 * One observability touchpoint. Every error path in the app calls captureError
 * instead of a bare console.error, so failures that used to vanish into Vercel
 * logs now (a) print a structured line locally and (b) reach Sentry with a
 * scope + context when SENTRY_DSN is configured. Sentry stays dormant without a
 * DSN, so this is a no-cost wrapper until you turn it on.
 */
import * as Sentry from "@sentry/nextjs";

export interface ErrorContext {
  /** A stable label for where this happened, e.g. "telegram.handleDocument". */
  scope: string;
  /** Any extra structured data worth attaching (ids, refs — no secrets). */
  extra?: Record<string, unknown>;
}

export function captureError(err: unknown, ctx: ErrorContext): void {
  const message = err instanceof Error ? err.message : String(err);

  // Always emit a structured local line (Vercel log drains ingest JSON).
  console.error(
    JSON.stringify({
      level: "error",
      scope: ctx.scope,
      message,
      ...(ctx.extra ? { extra: ctx.extra } : {}),
    })
  );

  // Forward to Sentry with scope + context (no-op without a DSN).
  Sentry.withScope((s) => {
    s.setTag("scope", ctx.scope);
    if (ctx.extra) s.setContext("extra", ctx.extra);
    if (err instanceof Error) {
      Sentry.captureException(err);
    } else {
      Sentry.captureMessage(message, "error");
    }
  });
}

/**
 * An expected, retryable operational condition. It stays searchable in Vercel
 * logs and becomes a Sentry breadcrumb, but does not create a Sentry issue.
 * Use only when the caller deliberately returns a retry response and durable
 * state makes the replay safe.
 */
export function observeWarning(message: string, ctx: ErrorContext): void {
  console.warn(
    JSON.stringify({
      level: "warn",
      scope: ctx.scope,
      message,
      ...(ctx.extra ? { extra: ctx.extra } : {}),
    })
  );
  Sentry.addBreadcrumb({
    category: ctx.scope,
    level: "warning",
    message,
    ...(ctx.extra ? { data: ctx.extra } : {}),
  });
}
