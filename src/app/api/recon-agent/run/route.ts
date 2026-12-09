/**
 * Manual "Run recon agent now" API — POST /api/recon-agent/run (REC-2)
 *
 * The Agent Inbox Recon tab's Run-now button. runReconAgent normally runs inside the
 * recon cron; the owner sometimes needs an on-demand pass — e.g. right after fixing a
 * load id so an unmatched evidence row now matches — without waiting for the next
 * scheduled run.
 *
 * NO per-day claim (mirrors the verify/AR Run-now routes): runReconAgent is idempotent —
 * the expiry is a converge-once flip and the propose skips a live outcome whose open card
 * carries the same fingerprint. That app-layer dedupe alone is NOT race-proof: this POST
 * can overlap the cron GET, and under READ COMMITTED both would read open=[] and double-
 * card. The real guarantee is the DB backstop — the PARTIAL unique index
 * "AgentAction_recon_open_unique" ON (orgId, entityId, actionType) WHERE status='Proposed'
 * AND agent='reconciliation' (migration 20260711210000_recon_card_unique); the losing
 * create is caught and skipped (savepoint-wrapped in proposeCards). requireRole(["owner",
 * "admin"]) — same tier as the verify/AR Run-now (an operational trigger).
 */
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { runReconAgent } from "@/lib/recon-agent/run";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    const result = await runReconAgent(org.orgId);

    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "reconAgent.manualRun",
          entityType: "Organization",
          entityId: org.orgId,
          changes: { after: result as unknown as Record<string, unknown> },
          route: "POST /api/recon-agent/run",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );

    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.recon-agent.run", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to run payment matching" }, { status: 500 });
  }
}
