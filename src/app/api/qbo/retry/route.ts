/**
 * POST /api/qbo/retry  { entity: "invoice" | "bill", id: string }
 *
 * Manually requeue a dead-lettered (or any error) QBO push. Resets the row's
 * consecutive-failure counter to 0 and clears its backoff stamp, so the next
 * daily cron run re-attempts it with a fresh retry budget. qboStatus /
 * qboLastError are LEFT AS-IS on purpose — the row stays visible in the sync-health
 * (Error) view until it actually succeeds (P2-4).
 *
 * Auth: owner/admin only — the same gate as /api/qbo/status + /api/qbo/sync-health,
 * the settings QuickBooks card. The audit event `qbo.retry` records a HUMAN actor
 * (the org session), NOT the qbo-sync systemActor — a person deliberately requeued
 * this. The audit is written INSIDE the same withOrg tx as the reset (logAction
 * needs the tx's RLS GUC), so a requeue and its evidence commit together.
 *
 * 404 when no matching row (wrong org, bad id, or nothing to reset) — mirrors
 * /api/jobs/retry's scoped-idempotent requeue.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, qboRetrySchema } from "@/lib/validation";
import { retryPush } from "@/lib/qbo/sync-health";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org; // 401 / 403 short-circuit

  const body = await request.json().catch(() => ({}));
  const parsed = parseOr400(qboRetrySchema, body);
  if (parsed instanceof NextResponse) return parsed;
  const { entity, id } = parsed;

  try {
    const found = await retryPush(org.orgId, entity, id, org, "POST /api/qbo/retry");
    if (!found) {
      return NextResponse.json(
        { error: "No matching QBO push row for that entity/id in this org." },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true, entity, id });
  } catch (error) {
    captureError(error, { scope: "api.qbo.retry.POST" });
    return NextResponse.json({ error: "Failed to requeue QBO push" }, { status: 500 });
  }
}
