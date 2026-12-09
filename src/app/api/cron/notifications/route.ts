/**
 * Daily notification dispatch (FND-2). Triggered externally (cron-job.org,
 * like /api/cron/billing) with `Authorization: Bearer CRON_JOB_KEY`. Fans
 * out over every org; one org's failure never aborts the rest.
 */
import { NextRequest, NextResponse } from "next/server";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { monitorCron } from "@/lib/cron-monitor";
import { dispatchAllOrgs } from "@/lib/notifications/dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return monitorCron("notifications", async () => {
    const perOrg = await dispatchAllOrgs();
    const errors = perOrg.filter((r) => r.error).length;
    const claimed = perOrg.reduce((n, r) => n + r.claimed, 0);
    return {
      result: NextResponse.json({ ok: errors === 0, orgs: perOrg.length, claimed, errors, perOrg }),
      summary: { orgs: perOrg.length, claimed, errors },
      failed: errors > 0,
    };
  });
}
