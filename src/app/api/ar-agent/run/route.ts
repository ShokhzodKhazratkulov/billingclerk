/**
 * Manual "Run agent now" API — POST /api/ar-agent/run (Stage 4 follow-up).
 *
 * The Agent Inbox header button lives on this route. Today runArAgentForOrg
 * only executes inside the daily billing cron (Phase D). The owner sometimes
 * needs an on-demand pass — e.g. right after fixing a broker's email or
 * marking a payment, or when the cron missed its window — without waiting for
 * the next scheduled run.
 *
 * WHY THIS ROUTE MUST NOT USE THE CRON'S PER-DAY CLAIM (read before touching):
 * the billing cron (src/app/api/cron/billing/route.ts, Phase D) wraps
 * runArAgentForOrg in an OUTER per-org-per-UTC-day NotificationLog claim
 * (kind="ar-agent-cron") so a double-fired cron invocation doesn't run the
 * stage twice in one day. If this manual route reused that SAME claim, a
 * manual run after the cron already claimed today's slot would silently
 * no-op forever (the claim insert would hit the unique violation and the
 * route would think it "ran" without doing anything) — exactly the scenario
 * the owner is trying to fix by clicking the button. So this route calls
 * runArAgentForOrg directly, with NO outer claim. Correctness instead rests
 * entirely on runArAgentForOrg's OWN internal per-invoice-per-day idempotency
 * (see run.ts's existingProposalBlocks): a rerun the same day skips any
 * financialsId that already has a Proposed row or ANY row created today, so
 * re-running manually after the cron (or after another manual run) is
 * duplicate-free by construction — it only proposes for invoices the cron
 * (or a prior manual run) hasn't touched yet today, e.g. newly-chaseable
 * invoices from a broker-email fix or a payment mark-paid that happened
 * after the cron already ran.
 *
 * requireRole(["owner","admin"]) — same tier as agent-config (this is an
 * operational trigger, not a per-user preference). The kill switch is
 * runArAgentForOrg's own first check (C-2): we don't duplicate that logic
 * here, we just surface it cleanly as a 409 (result.enabled === false) rather
 * than letting the caller misread an empty "0 proposed" run as "nothing to
 * chase" when the agent is actually disabled.
 *
 * NO caps bypass, NO autonomy change: this only triggers the SAME
 * runArAgentForOrg the cron calls, under the org's existing config. If
 * autonomy is draft-only, this manual run generates draft proposals only —
 * exactly like the cron would. If autonomy allows auto-send, this manual run
 * can auto-execute up to the SAME daily/per-broker caps the cron already
 * respects (executor re-checks caps at send time either way) — this route
 * grants no additional reach.
 */
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { runArAgentForOrg } from "@/lib/ar-agent/run";

export async function POST(request: Request) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    // "manual" — plan §6.3's health windows differ between the scheduled and the
    // operator-initiated path ("Delayed" is a statement about the CRON path), so
    // the trigger is declared by whoever started the run, never inferred.
    const result = await runArAgentForOrg(org.orgId, new Date(), "manual");

    if (!result.enabled) {
      // Kill switch is on — runArAgentForOrg did no reads/writes/sends. Surface
      // this as a clean 409 (not a masked empty success) so the Inbox button can
      // tell the owner "the agent is disabled" instead of "nothing to chase".
      // `error` rides alongside the full result: the shared requestJson client
      // helper throws `body.error` on any non-2xx, so this is what the button's
      // onError/toast actually displays; the full result is still in the body
      // for any caller that reads the raw response.
      return NextResponse.json(
        { ...result, error: "Collections automation is paused — enable it in Settings to run." },
        { status: 409 }
      );
    }

    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "arAgent.manualRun",
          entityType: "Organization",
          entityId: org.orgId,
          changes: { after: result as unknown as Record<string, unknown> },
          route: "POST /api/ar-agent/run",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );

    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.ar-agent.run", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to run collections automation" }, { status: 500 });
  }
}
