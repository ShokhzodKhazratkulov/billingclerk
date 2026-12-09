import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { transitionInspection } from "@/lib/roadside/write";
import { roadsideStatusActionSchema } from "@/lib/roadside/validation";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire, roadsideJsonBody } from "@/lib/roadside/route-support";

// POST { action: "close" | "reopen" } (ARCH-SPEC-tree2 §5.8, §6 row 9; D-5).
// Order, so the session is resolved ONCE and no body is parsed before the
// coarse gate: (1) requireRole with the WIDEST list either action needs —
// a driver/accountant/readonly session 403s before the body is read;
// (2) parse; (3) reopen is admin-only (owner bypasses) — the exact
// require-role.ts refusal shape so the client sees one vocabulary. R-4:
// status/route.test.ts pins that a dispatcher reopen 403s with withOrg
// never called, and that a dispatcher close succeeds.

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await roadsideJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(roadsideStatusActionSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    if (parsed.action === "reopen" && org.role !== "admin" && org.role !== "owner") {
      return NextResponse.json({ error: "Forbidden", need: ["admin"], have: org.role }, { status: 403 });
    }
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await transitionInspection(tx, org.orgId, id, parsed.action, org.email);
      if (!write.ok) return write;
      // Panel L3-F1: reopen is the one row that DESTROYS a certification, so
      // it records whose stamp it cleared (read under the writer's lock) —
      // never only `after: { status }`.
      const before = write.before;
      await logAction(
        org,
        {
          action: `roadside.${parsed.action}`,
          entityType: "RoadsideInspection",
          entityId: id,
          changes:
            parsed.action === "reopen"
              ? {
                  before: { status: before.status, correctedAt: before.correctedAt, certifiedByEmail: before.certifiedByEmail, certificationNote: before.certificationNote },
                  after: { status: write.inspection.status },
                }
              : { before: { status: before.status }, after: { status: write.inspection.status } },
          route: "POST /api/safety/roadside/[id]/status",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({
      inspection: roadsideInspectionWire(result.inspection, org.orgId),
    });
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.status.POST", { orgId: org.orgId });
  }
}
