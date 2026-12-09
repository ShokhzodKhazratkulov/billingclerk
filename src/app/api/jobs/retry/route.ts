/**
 * Manually requeue a dead-lettered (Failed) ingestion job. After a job exhausts
 * maxAttempts the worker marks it Failed and stops touching it; this route lets
 * an authorized user push it back into the queue (e.g. after fixing whatever made
 * the parse fail, or a transient external outage has cleared).
 *
 * POST /api/jobs/retry  { id: string }
 *
 * - Role-gated to admin/dispatcher (owner bypasses) — same tier that manages loads.
 * - RLS-safe: the requeue runs inside withOrg(orgId) so it works under rls_app.
 * - Idempotent + scoped: updateMany WHERE { id, orgId, status: 'Failed' }. A job
 *   that isn't Failed (already Pending/Processing/Done, or belongs to another org)
 *   matches 0 rows → 404, never double-queues or crosses tenants.
 * - Resets attempts to 0 and clears nextAttemptAt so the next worker tick claims
 *   it immediately with a fresh retry budget.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { parseOr400 } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const retrySchema = z.object({ id: z.string().min(1) });

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org; // 401 / 403 short-circuit

  const body = await request.json().catch(() => ({}));
  const parsed = parseOr400(retrySchema, body);
  if (parsed instanceof NextResponse) return parsed;
  const { id } = parsed;

  try {
    // Requeue + audit inside ONE withOrg tx — logAction requires the tx (it sets
    // the RLS GUC; without it the audit insert is denied under rls_app).
    const count = await withOrg(org.orgId, async (tx) => {
      const result = await tx.ingestionJob.updateMany({
        // status:'Failed' makes this idempotent — only a dead-lettered job is
        // requeued; orgId keeps it tenant-scoped on top of RLS.
        where: { id, orgId: org.orgId, status: "Failed" },
        data: { status: "Pending", attempts: 0, nextAttemptAt: null, lastError: null },
      });
      if (result.count > 0) {
        await logAction(
          org,
          {
            action: "job.retry",
            entityType: "IngestionJob",
            entityId: id,
            route: "POST /api/jobs/retry",
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
      }
      return result.count;
    });

    if (count === 0) {
      return NextResponse.json(
        { error: "No failed job with that id (already requeued, processing, or not found)." },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, requeued: id });
  } catch (error) {
    captureError(error, { scope: "api.jobs.retry.POST" });
    return NextResponse.json({ error: "Failed to requeue job" }, { status: 500 });
  }
}
