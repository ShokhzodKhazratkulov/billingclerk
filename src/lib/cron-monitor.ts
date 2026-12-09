import * as Sentry from "@sentry/nextjs";

export type CronSummary = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

export interface CronExecution<T> {
  result: T;
  summary: CronSummary;
  /** Marks an intentional 2xx response as an operationally failed run. */
  failed?: boolean;
}

type MonitorConfig = NonNullable<
  Parameters<typeof Sentry.captureCheckIn>[1]
>;

// Keep repository-owned schedules beside the check-in boundary so each run
// upserts enough metadata for Sentry to detect a missed execution. Externally
// scheduled jobs are intentionally omitted until their schedules are declared
// in source rather than guessed from observed cadence.
const MONITOR_CONFIGS: Readonly<Record<string, MonitorConfig>> = {
  billing: {
    schedule: { type: "crontab", value: "0 8 * * *" },
    checkinMargin: 15,
    maxRuntime: 5,
    timezone: "UTC",
  },
  retention: {
    schedule: { type: "crontab", value: "0 4 * * *" },
    checkinMargin: 15,
    maxRuntime: 5,
    timezone: "UTC",
  },
  // External cron-job.org schedule, declared here now that its cadence is an
  // owner decision rather than an inference from runtime traffic.
  "storage-intents": {
    schedule: { type: "crontab", value: "*/15 * * * *" },
    checkinMargin: 5,
    maxRuntime: 1,
    timezone: "UTC",
  },
  "gmail-watch-renewal": {
    schedule: { type: "crontab", value: "0 5 * * *" },
    checkinMargin: 15,
    maxRuntime: 5,
    timezone: "UTC",
  },
  "sync-qbo": {
    schedule: { type: "crontab", value: "0 6 * * *" },
    checkinMargin: 15,
    maxRuntime: 5,
    timezone: "UTC",
  },
  // FND-2 alert dispatch (compliance / maintenance / insurance), external
  // cron-job.org trigger; daily after the billing run so the digest carries
  // the day's derived states.
  notifications: {
    schedule: { type: "crontab", value: "30 8 * * *" },
    checkinMargin: 15,
    maxRuntime: 5,
    timezone: "UTC",
  },
  // R11 REMOVED `attention-reconcile`. Its route, its vercel.json entry and this
  // monitor config all went in one commit, deliberately: a Sentry cron monitor
  // for a path that 404s reports a MISSED CHECK-IN every day forever, which
  // trains the operator to ignore the one alarm channel this system has. The
  // job itself did not disappear — `/api/cron/tick` runs the spine's reconciler
  // through `src/lib/inbox/reconcile-hook.ts` every 10 minutes, which is a
  // tighter cadence than the daily floor this entry ever declared.
  //
  // The DAILY floor declared in vercel.json. WINDOW-CLOSING means a slower
  // external trigger only costs detection latency (`signals.ts`'s header), so
  // extra check-ins from a tighter external cadence are expected; this config
  // buys detection of a MISSED day.
  "inbox-signals": {
    schedule: { type: "crontab", value: "30 7 * * *" },
    checkinMargin: 15,
    maxRuntime: 5,
    timezone: "UTC",
  },
  // cron-job.org owns the measured ten-minute cadence. This monitors actual
  // after-response worker completion, never just durable HTTP acceptance.
  tick: {
    schedule: { type: "crontab", value: "*/10 * * * *" },
    checkinMargin: 5,
    maxRuntime: 5,
    timezone: "UTC",
  },
};

function isServerErrorResponse(value: unknown): boolean {
  return value instanceof Response && value.status >= 500;
}

function captureCheckInSafely(
  checkIn: Parameters<typeof Sentry.captureCheckIn>[0],
  monitorConfig?: MonitorConfig
): string | undefined {
  try {
    return Sentry.captureCheckIn(checkIn, monitorConfig);
  } catch (error) {
    // Monitoring must never change whether the cron itself runs or succeeds.
    console.error(
      JSON.stringify({
        level: "error",
        scope: "cron.monitor.check-in",
        message: error instanceof Error ? error.message : String(error),
      })
    );
    return undefined;
  }
}

/**
 * Pairs Sentry cron check-ins around one authorized execution.
 *
 * Sentry's check-in payload supports slug, status, id, and duration but no
 * arbitrary fields. Aggregate-only summary data is therefore emitted as a
 * structured log alongside the paired check-in id.
 */
export async function monitorCron<T extends CronExecution<unknown>>(
  monitorSlug: string,
  execute: () => Promise<T>
): Promise<T["result"]> {
  const startedAt = Date.now();
  const checkInId = captureCheckInSafely({
    monitorSlug,
    status: "in_progress",
  }, MONITOR_CONFIGS[monitorSlug]);

  const finish = (
    status: "ok" | "error",
    summary: CronSummary
  ): void => {
    const duration = Math.max(0, Date.now() - startedAt) / 1000;
    if (checkInId) {
      captureCheckInSafely({
        monitorSlug,
        status,
        checkInId,
        duration,
      });
    }
    const log = JSON.stringify({
        level: status === "error" ? "error" : "info",
        scope: "cron.monitor",
        monitorSlug,
        checkInId: checkInId ?? null,
        status,
        duration,
        summary,
      });
    if (status === "error") console.error(log);
    else console.info(log);
  };

  try {
    const execution = await execute();
    const status =
      execution.failed || isServerErrorResponse(execution.result)
        ? "error"
        : "ok";
    finish(status, execution.summary);
    return execution.result;
  } catch (error) {
    finish("error", { thrown: true });
    throw error;
  }
}
