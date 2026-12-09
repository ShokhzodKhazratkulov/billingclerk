/**
 * Reconciliation agent cron — GET /api/cron/recon-agent
 *
 * Re-runs the three-signal match over every org's OPEN evidence (status unmatched |
 * held) and refreshes cards. A load whose id got fixed yesterday matches today, and a
 * load hand-marked Paid expires its stale card — the standing pipeline the roadmap's
 * open items call for (turn one-time parsers into a continuous T0 sweep). Fans out per
 * org like the verify/billing crons; per-org failure is isolated. Best-effort tail
 * work — no sends, NO money writes (REC-1 proposes; REC-2 executes).
 *
 * Externally triggered by cron-job.org, same as verify-agent/process-jobs.
 * Auth: Authorization: Bearer CRON_JOB_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { runReconAgent, type ReconAgentRunResult } from "@/lib/recon-agent/run";
import { automationEnabled } from "@/lib/automation-prefs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Mirrors the verify cron: per-org sequential DB work, 300s headroom so a slow org
// never times out the tenants after it.
export const maxDuration = 300;
const CRON_WORK_BUDGET_MS = 285_000;

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("recon-agent", async () => {
    const deadlineAt = Date.now() + CRON_WORK_BUDGET_MS;
    const orgs = await prisma.organization.findMany({ select: { id: true } });
    const results: Array<
      ReconAgentRunResult |
      { orgId: string; error: true } |
      { orgId: string; ok: true; skipped: "automation_disabled" }
    > = [];
    let deferred = 0;
    for (const [index, { id: orgId }] of orgs.entries()) {
      if (Date.now() >= deadlineAt) {
        deferred = orgs.length - index;
        break;
      }
      // Per-org isolation: one tenant's failure must not abort the fan-out.
      try {
        if (!(await automationEnabled(orgId, "reconAgent"))) {
          results.push({ orgId, ok: true, skipped: "automation_disabled" });
          continue;
        }
        results.push(
          await runReconAgent(orgId, "cron", {
            adjudicationDeadlineAt: deadlineAt,
          })
        );
      } catch (e) {
        captureError(e, { scope: "cron.recon-agent.org", extra: { orgId } });
        results.push({ orgId, error: true });
      }
    }
    const orgErrors = results.filter((result) => "error" in result).length;
    const skipped = results.filter((result) => "skipped" in result).length;
    const aiFailures = results.reduce(
      (total, result) => total + ("aiFailures" in result ? result.aiFailures : 0),
      0,
    );
    return {
      result: NextResponse.json({
        orgs: orgs.length,
        processed: results.length,
        deferred,
        aiFailures,
        results,
      }),
      failed: orgErrors > 0 || aiFailures > 0 || deferred > 0,
      summary: {
        orgs: orgs.length,
        processed: results.length,
        deferred,
        orgErrors,
        aiFailures,
        skipped,
      },
    };
  });
}
