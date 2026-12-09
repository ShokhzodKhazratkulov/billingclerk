/**
 * GET /api/jobs — the ingestion-jobs list backing the /jobs page (Phase 7 #2).
 *
 * The ops-status chip only ever shipped the newest 5 Failed jobs (for one-tap
 * retry); this is the full surface — every job, filterable by status, paged.
 * Read-only + org-scoped inside withOrg (RLS), same auth tier as /api/status/ops
 * (requireOrgSession: any member can SEE the pipeline; retry stays admin/
 * dispatcher-gated on its own route).
 *
 * Query: ?status=Pending|Processing|Done|Failed (optional), ?take=, ?skip=.
 * Returns { jobs, total } so the page can paginate without a second count call.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const JOB_STATUSES = ["Pending", "Processing", "Done", "Failed"] as const;
const DEFAULT_TAKE = 100;
const MAX_TAKE = 200;

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const { searchParams } = new URL(request.url);
  const statusParam = searchParams.get("status");
  const status = JOB_STATUSES.includes(statusParam as (typeof JOB_STATUSES)[number])
    ? (statusParam as (typeof JOB_STATUSES)[number])
    : undefined;

  // Clamp paging so a hostile/large ?take= can't pull the whole table.
  const take = Math.min(
    Math.max(Number(searchParams.get("take")) || DEFAULT_TAKE, 1),
    MAX_TAKE
  );
  const skip = Math.max(Number(searchParams.get("skip")) || 0, 0);

  try {
    const where = { orgId: org.orgId, ...(status ? { status } : {}) };
    const [rows, total] = await withOrg(org.orgId, (tx) =>
      Promise.all([
        tx.ingestionJob.findMany({
          where,
          orderBy: { updatedAt: "desc" },
          take,
          skip,
          select: {
            id: true,
            status: true,
            kind: true,
            filename: true,
            attempts: true,
            maxAttempts: true,
            lastError: true,
            loadId: true,
            createdAt: true,
            updatedAt: true,
            processedAt: true,
          },
        }),
        tx.ingestionJob.count({ where }),
      ])
    );

    return NextResponse.json({
      // lastError is worker-internal text — cap it (same as /api/status/ops) so
      // one giant stack trace can't bloat the payload.
      jobs: rows.map((j) => ({
        ...j,
        lastError: j.lastError ? j.lastError.slice(0, 500) : null,
      })),
      total,
    });
  } catch (error) {
    captureError(error, { scope: "api.jobs.GET" });
    return NextResponse.json({ error: "Failed to fetch jobs" }, { status: 500 });
  }
}
