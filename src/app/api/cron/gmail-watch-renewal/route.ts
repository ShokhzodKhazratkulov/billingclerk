/**
 * Daily Gmail Pub/Sub watch renewal plus bounded history catch-up. cron-job.org
 * authenticates with Authorization: Bearer CRON_JOB_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { monitorCron } from "@/lib/cron-monitor";
import { runGmailWatchRenewalSweep } from "@/lib/gmail/watch-renewal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("gmail-watch-renewal", async () => {
    const sweep = await runGmailWatchRenewalSweep();
    return {
      result: NextResponse.json({
        ok: true,
        results: sweep.results,
        catchUps: sweep.catchUps,
      }),
      summary: sweep.summary,
      failed: sweep.failed,
    };
  });
}
