import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

/**
 * GET /api/audit?entityType=load&entityId=<id> — the who-did-what history for
 * one entity (P-TIER2.6: surfacing the audit trail the mutating routes already
 * write). Read-only; AuditLog is RLS-governed, so the query runs inside
 * withOrg with an explicit orgId filter like every other tenant read.
 *
 * Returns newest-first, capped at 50 — the drawer shows recent history, not a
 * full export (that's a compliance-report concern, not a UI one). `changes` is
 * the stored secret-masked JSON string; the client parses it defensively.
 */
export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const entityType = request.nextUrl.searchParams.get("entityType") ?? "";
  const entityId = request.nextUrl.searchParams.get("entityId") ?? "";
  // Both required and sane-length — this endpoint answers "history of THIS
  // record", never an unbounded org-wide log dump.
  if (!entityType || !entityId || entityType.length > 40 || entityId.length > 60) {
    return NextResponse.json({ error: "entityType and entityId are required" }, { status: 400 });
  }
  try {
    const entries = await withOrg(org.orgId, (tx) =>
      tx.auditLog.findMany({
        where: { orgId: org.orgId, entityType, entityId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          action: true,
          userEmail: true,
          role: true,
          changes: true,
          createdAt: true,
        },
      })
    );
    return NextResponse.json(entries);
  } catch (error) {
    captureError(error, { scope: "api.audit.GET" });
    return NextResponse.json({ error: "Failed to fetch audit history" }, { status: 500 });
  }
}
