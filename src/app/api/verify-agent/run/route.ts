/**
 * Manual "Run verify agent now" API — POST /api/verify-agent/run
 *
 * The Agent Inbox Verify tab's Run-now button. runVerifyAgent normally runs inside the
 * verify cron; the owner sometimes needs an on-demand pass — e.g. right after attaching
 * a ratecon or correcting a rate — without waiting for the next scheduled run.
 *
 * NO per-day claim (mirrors the AR Run-now route's reasoning): runVerifyAgent is
 * idempotent — the expiry is a converge-once flip and the propose skips a live
 * finding whose open card carries the same fingerprint. That app-layer dedupe alone
 * is NOT race-proof: this POST can overlap the cron GET, and under READ COMMITTED
 * both would read open=[] and double-card. The real guarantee is the DB backstop —
 * the PARTIAL unique index "AgentAction_verify_open_unique" ON (orgId, entityId,
 * actionType) WHERE status='Proposed' AND agent='money-verify' (migration
 * 20260711030000_verify_card_unique); the losing create is caught and skipped
 * (savepoint-wrapped in proposeCards), so a concurrent Run-now + cron never leaves
 * two open cards for one finding. requireRole(["owner","admin"]) — same tier as
 * the AR Run-now (an operational trigger, not a per-user preference).
 */
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { runVerifyAgent } from "@/lib/verify-agent/run";

export async function POST(request: Request) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    // "manual" so AgentRun health can tell an operator-triggered pass from the
    // scheduled one (plan §6.3's Delayed window is about the SCHEDULED path).
    const result = await runVerifyAgent(org.orgId, "manual");

    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "verifyAgent.manualRun",
          entityType: "Organization",
          entityId: org.orgId,
          changes: { after: result as unknown as Record<string, unknown> },
          route: "POST /api/verify-agent/run",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );

    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.verify-agent.run", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to run load and billing checks" }, { status: 500 });
  }
}
