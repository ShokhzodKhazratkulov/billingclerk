import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { captureError } from "@/lib/observe";
import { sweepStorageWriteIntents } from "@/lib/storage-intent-sweep";
import { STORAGE_INTENT_ROUTE_WORK_BUDGET_MS } from "./work-budget";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// cron-job.org's default request window is 30 seconds. Stop application work
// six seconds earlier so monitoring and response serialization also finish.
export const maxDuration = 30;

/** Storage-only recovery, externally driven by cron-job.org every 15 minutes
 * with Authorization: Bearer $CRON_JOB_KEY. Broad retention remains daily. */
export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const deadlineAt = Date.now() + STORAGE_INTENT_ROUTE_WORK_BUDGET_MS;
  return monitorCron("storage-intents", async () => {
    try {
      const sweep = await sweepStorageWriteIntents(new Date(), { deadlineAt });
      // cron-job.org can retain response bodies. Keep this exact allowlist
      // aggregate-only: stable tenant IDs and per-org details stay in-process.
      const response = {
        ok: sweep.summary.failed === 0 && !sweep.summary.deadlineReached,
        orgsExamined: sweep.orgsExamined,
        scanned: sweep.summary.scanned,
        cleaned: sweep.summary.cleaned,
        receipted: sweep.summary.receipted,
        failed: sweep.summary.failed,
        deadlineReached: sweep.summary.deadlineReached,
      };
      const failed = !response.ok;
      return {
        // cron-job.org derives job failure/recovery state from HTTP status,
        // not the JSON body. Preserve the aggregate diagnostics, but make an
        // incomplete or failed sweep a visible scheduler failure.
        result: NextResponse.json(response, { status: failed ? 503 : 200 }),
        summary: response,
        failed,
      };
    } catch (error) {
      captureError(error, { scope: "cron.storage-intents" });
      return {
        result: NextResponse.json(
          { error: "storage intent sweep failed" },
          { status: 500 }
        ),
        summary: { failed: true },
      };
    }
  });
}
