import { NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

/**
 * GET /api/status/ops — the operational trust signals for the header chip
 * (P-TIER2.7): are background systems healthy, and how fresh is the data?
 * Ops people distrust dashboards without freshness stamps; this is the one
 * cheap endpoint that answers "is anything silently broken right now".
 *
 * All counts/timestamps are org-scoped reads inside withOrg (RLS).
 */
export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const [pendingJobs, failedJobs, recentFailed, lastJob, lastQbo] = await withOrg(org.orgId, (tx) =>
      Promise.all([
        // In-flight ingestion work (Telegram docs mid-pipeline).
        tx.ingestionJob.count({
          where: { orgId: org.orgId, status: { in: ["Pending", "Processing"] } },
        }),
        // Gave-up jobs — the "something needs a human" signal.
        tx.ingestionJob.count({ where: { orgId: org.orgId, status: "Failed" } }),
        // Newest dead-lettered jobs, capped: the header chip offers per-job retry
        // from this list (POST /api/jobs/retry requeues by id — without ids here
        // the only place an operator could find one is the worker logs).
        tx.ingestionJob.findMany({
          where: { orgId: org.orgId, status: "Failed" },
          orderBy: { updatedAt: "desc" },
          take: 5,
          select: { id: true, filename: true, kind: true, lastError: true, updatedAt: true },
        }),
        // Freshness: when did the pipeline last complete anything?
        tx.ingestionJob.findFirst({
          where: { orgId: org.orgId, status: "Done" },
          orderBy: { updatedAt: "desc" },
          select: { updatedAt: true },
        }),
        // Freshness of the QBO mirror: latest successful invoice sync.
        tx.financials.aggregate({
          where: { orgId: org.orgId },
          _max: { qboSyncedAt: true },
        }),
      ])
    );
    return NextResponse.json({
      pendingJobs,
      failedJobs,
      // lastError is worker-internal text — cap it so one giant stack trace
      // can't bloat a 60s-polled payload.
      recentFailed: recentFailed.map((j) => ({
        ...j,
        lastError: j.lastError ? j.lastError.slice(0, 200) : null,
      })),
      lastJobDoneAt: lastJob?.updatedAt ?? null,
      lastQboSyncAt: lastQbo._max.qboSyncedAt ?? null,
    });
  } catch (error) {
    captureError(error, { scope: "api.status.ops.GET" });
    return NextResponse.json({ error: "Failed to fetch ops status" }, { status: 500 });
  }
}
