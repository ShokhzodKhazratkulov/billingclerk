/** cron-job.org's free plan waits 30s; Vercel can run this worker for 300s.
 * Persist a dispatch receipt, then acknowledge acceptance promptly. Next's
 * after() keeps the worker invocation alive after the response is delivered.
 * Completion is recorded separately; the next trigger recovers abandoned work
 * and reports the preceding failure instead of hiding it behind a fresh 202.
 *
 * The legacy recon-agent/verify-agent schedules must remain retired: only tick
 * participates in GraphSchedule's leases. No Vercel Cron is registered.
 */
import { after, NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { requestInboxTick } from "@/lib/inbox/tick-dispatch-state";
import { executeInboxTick } from "@/lib/inbox/tick-dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Includes work after the HTTP response; tick.ts reserves 60s for settlement.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const receipt = await requestInboxTick();
    if (receipt.status === "queued") {
      after(() => executeInboxTick(receipt.runId, startedAt));
    }
    return NextResponse.json({
      accepted: true,
      state: receipt.status,
      runId: receipt.runId,
      previousFailure: receipt.failure,
      completedAt: receipt.finishedAt,
    }, { status: receipt.failure ? 503 : receipt.status === "completed" ? 200 : 202 });
  } catch (error) {
    captureError(error, { scope: "cron.inbox-tick.dispatch" });
    return NextResponse.json({ error: "Unable to accept the inbox tick" }, { status: 503 });
  }
}
