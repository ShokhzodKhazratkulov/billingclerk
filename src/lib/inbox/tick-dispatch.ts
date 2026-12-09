import "server-only";
import { flush } from "@sentry/nextjs";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { claimInboxTick, finishInboxTick } from "./tick-dispatch-state";
import { INBOX_TICK_BUDGET_MS, runInboxTick } from "./tick";

/** Runs in Next's after()/Vercel waitUntil lifecycle, never as an untracked
 * floating promise. The durable receipt survives a lost callback; the next
 * cron trigger retries it. GraphSchedule's per-engine leases remain intact. */
export async function executeInboxTick(runId: string, requestStartedAt: number): Promise<void> {
  try {
    if (!await claimInboxTick(runId)) return;
    await monitorCron("tick", async () => {
      try {
        // Admission/claim time consumes this same invocation's 300s ceiling.
        const budgetMs = INBOX_TICK_BUDGET_MS - (Date.now() - requestStartedAt);
        if (budgetMs < 30_000) throw new Error("Inbox tick dispatch exhausted its work budget");
        const tick = await runInboxTick(new Date(), { budgetMs });
        console.info("[inbox-tick] full result", JSON.stringify(tick));
        const summary = {
          orgs: tick.orgs, orgErrors: tick.orgErrors,
          orgsSkippedForDeadline: tick.orgsSkippedForDeadline,
          runsSkippedForDeadline: tick.runsSkippedForDeadline,
          claimed: tick.claimed, lostRaces: tick.lostRaces, ran: tick.ran,
          skipped: tick.skipped, failed: tick.failed,
          budgetExhausted: tick.budgetExhausted, unsettled: tick.unsettled,
          hookErrors: tick.hookErrors, wrapped: tick.wrapped,
          deadManPinged: tick.deadManPinged,
        };
        const failed = tick.orgErrors > 0 || tick.orgsSkippedForDeadline > 0 ||
          tick.runsSkippedForDeadline > 0 || tick.failed > 0 ||
          tick.budgetExhausted > 0 || tick.unsettled > 0 || tick.hookErrors > 0;
        if (!await finishInboxTick(runId, failed)) {
          throw new Error("Inbox tick lost its dispatch lease before settlement");
        }
        return { result: undefined, summary, failed };
      } catch (error) {
        // If settlement itself fails, leave the running receipt recoverable.
        try { await finishInboxTick(runId, true); } catch (settleError) {
          captureError(settleError, { scope: "cron.inbox-tick.dispatch-settle" });
        }
        throw error; // monitorCron must record ERROR, never an acceptance success.
      }
    });
  } catch (error) {
    captureError(error, { scope: "cron.inbox-tick.worker" });
  } finally {
    // The route's automatic Sentry flush finished at HTTP acceptance. Keep the
    // after() lifetime open for the completion check-in/error transport too.
    try {
      if (!await flush(2_000)) console.error("[inbox-tick] completion telemetry flush timed out");
    } catch (error) {
      console.error("[inbox-tick] completion telemetry flush failed", error);
    }
  }
}
