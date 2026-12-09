/**
 * Inbox signal watch cron — GET /api/cron/inbox-signals
 *
 * The production entry point for `runInboxSignalWatchSweep`
 * (`@/lib/inbox/signal-watch-sweep`): per-org, closes every registered
 * `InboxSignal` stream's unclosed hour buckets, recomputes `InboxBaseline`,
 * and fires/resolves `InboxItem` pipeline alarms — Drought, Degradation,
 * NeverRan, TriggerMissing (`docs/INBOX_CONTRACT.md` §8, the C-48 killer).
 * Fans out with per-org isolation and a durable fairness cursor, exactly like
 * `attention-reconcile`; all logic lives in `@/lib/inbox`.
 *
 * R8 EXTENSION. After each org's window closes, this route is also the
 * NIGHTLY COVERAGE driver for the closure verifier
 * (`@/lib/inbox/closure-verifier`) and the snooze-expiry sweep
 * (`@/lib/inbox/snooze-expiry`) — both isolated per org and from EACH OTHER
 * inside `runInboxSignalWatchSweep`, so a failure in either never aborts the
 * pipeline-alarm pass or the other sub-sweep. The R5 tick hook (both modules'
 * own `registerInboxTickHook` calls) is a much smaller, more frequent slice;
 * this route is the once-daily backstop that guarantees full coverage
 * regardless of whether an org's tick is running at all.
 *
 * SCHEDULE. cron-job.org owns the external cadence; this repository registers
 * no Vercel Cron. WINDOW-CLOSING means a slower external cadence only costs
 * detection latency, never a lost bucket.
 *
 * Auth: Authorization: Bearer CRON_JOB_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { runInboxSignalWatchSweep } from "@/lib/inbox/signal-watch-sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Mirrors the verify/recon/attention-reconcile crons: per-org sequential DB
// work, 300s headroom so a slow org never times out the tenants after it.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("inbox-signals", async () => {
    try {
      // ONE clock for the whole sweep, exactly like attention-reconcile: the
      // bucket boundary and every `computedAt`/`resolvedAt` it writes share
      // this instant.
      const sweep = await runInboxSignalWatchSweep(new Date());
      return {
        result: NextResponse.json(sweep),
        // An unreached tenant or a per-org error is an operational failure,
        // not a quiet truncation (D-2026-0719-9).
        failed:
          sweep.orgErrors > 0 ||
          sweep.orgsSkippedForDeadline > 0 ||
          sweep.closureVerifyErrors > 0 ||
          // A truncated nightly report is a lower bound, not a completed daily
          // sweep — the whole reason this route exists is to GUARANTEE full
          // coverage, so a page limit hit is an operational failure, not a
          // quiet truncation (same D-2026-0719-9 doctrine as the two lines
          // above). A tripped circuit breaker is worth paging on immediately.
          sweep.closureVerifyTruncatedOrgs > 0 ||
          sweep.closureVerifyCircuitOpenOrgs > 0 ||
          sweep.snoozeExpiryErrors > 0,
        summary: {
          orgs: sweep.orgs,
          orgErrors: sweep.orgErrors,
          orgsSkippedForDeadline: sweep.orgsSkippedForDeadline,
          wrapped: sweep.wrapped,
          firedTotal: sweep.firedTotal,
          resolvedTotal: sweep.resolvedTotal,
          closureVerifyErrors: sweep.closureVerifyErrors,
          closureAutoResolvedTotal: sweep.closureAutoResolvedTotal,
          closureReopenedTotal: sweep.closureReopenedTotal,
          closureVerifyTruncatedOrgs: sweep.closureVerifyTruncatedOrgs,
          closureVerifyCircuitOpenOrgs: sweep.closureVerifyCircuitOpenOrgs,
          snoozeExpiryErrors: sweep.snoozeExpiryErrors,
          snoozeRestoredTotal: sweep.snoozeRestoredTotal,
        },
      };
    } catch (e) {
      // Only reachable from the org enumeration itself — every per-org
      // failure is already isolated inside the sweep.
      captureError(e, { scope: "cron.inbox-signals" });
      return {
        result: NextResponse.json({ error: "Failed to update Inbox system health" }, { status: 500 }),
        summary: { failed: true },
      };
    }
  });
}
