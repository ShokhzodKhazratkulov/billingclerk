/**
 * Money-verify agent cron — GET /api/cron/verify-agent
 *
 * Sweeps every org's judgeable BILL loads for the three verify findings (gross-mismatch
 * / no-doc / post-doc-drift), expiring stale cards and proposing fresh ones. Fans out
 * over every org like the billing cron does; per-org failure is isolated (one tenant's
 * throw must not abort the fan-out). Best-effort tail work — no sends, no money writes.
 *
 * Externally triggered by cron-job.org on its configured cadence, same as
 * process-jobs. Auth: Authorization: Bearer CRON_JOB_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { runVerifyAgent, type VerifyAgentRunResult } from "@/lib/verify-agent/run";
import { automationEnabled } from "@/lib/automation-prefs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Mirrors the billing cron: this fans out per-org sequential DB work. 300s gives the
// whole sweep real headroom so a slow org never times out the tenants after it.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("verify-agent", async () => {
    const orgs = await prisma.organization.findMany({ select: { id: true } });
    const results: Array<
      VerifyAgentRunResult |
      { orgId: string; error: true } |
      { orgId: string; ok: true; skipped: "automation_disabled" }
    > = [];
    for (const { id: orgId } of orgs) {
      // Per-org isolation: one tenant's failure must not abort the fan-out.
      try {
        if (!(await automationEnabled(orgId, "verifyAgent"))) {
          results.push({ orgId, ok: true, skipped: "automation_disabled" });
          continue;
        }
        results.push(await runVerifyAgent(orgId));
      } catch (e) {
        captureError(e, { scope: "cron.verify-agent.org", extra: { orgId } });
        results.push({ orgId, error: true });
      }
    }
    const orgErrors = results.filter((result) => "error" in result).length;
    const skipped = results.filter((result) => "skipped" in result).length;
    return {
      result: NextResponse.json({ orgs: results.length, results }),
      failed: orgErrors > 0,
      summary: { orgs: results.length, orgErrors, skipped },
    };
  });
}
