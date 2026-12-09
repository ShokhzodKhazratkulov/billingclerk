import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction, moneyEditChanges } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { removeViolation, updateViolation } from "@/lib/roadside/write";
import { roadsideViolationUpdateSchema } from "@/lib/roadside/validation";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire, roadsideJsonBody } from "@/lib/roadside/route-support";

// One violation line (ARCH-SPEC-tree2 §6 rows 6-7). admin|dispatcher. Both
// verbs go through the writer, which locks the INSPECTION first (never the
// violation — C-57), refuses off-Open (violations-frozen 409, C-30) and
// recomputes the rollup. A fine change is audited through moneyEditChanges
// so the row carries the before/after diff, never just a status (§5.7).

type Ctx = { params: Promise<{ id: string; violationId: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await roadsideJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(roadsideViolationUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const { id, violationId } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await updateViolation(tx, org.orgId, id, violationId, parsed);
      if (!write.ok) return write;
      const before = write.before ?? write.violation;
      const money = moneyEditChanges({ fineCents: before.fineCents }, { fineCents: write.violation.fineCents });
      await logAction(
        org,
        {
          action: "roadside.violation.update",
          entityType: "RoadsideInspection",
          entityId: id,
          changes: {
            violationId,
            ...(money ?? {}),
            patch: parsed,
            rollup: { outOfService: write.inspection.outOfService, totalFineCents: write.inspection.totalFineCents },
          },
          route: "PATCH /api/safety/roadside/[id]/violations/[violationId]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({
      violation: result.violation,
      inspection: roadsideInspectionWire(result.inspection, org.orgId),
    });
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.violation.PATCH", { orgId: org.orgId });
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const { id, violationId } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await removeViolation(tx, org.orgId, id, violationId);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "roadside.violation.remove",
          entityType: "RoadsideInspection",
          entityId: id,
          changes: {
            violationId,
            before: { section: write.removed.section, outOfService: write.removed.outOfService, fineCents: write.removed.fineCents },
            rollup: { outOfService: write.inspection.outOfService, totalFineCents: write.inspection.totalFineCents },
          },
          route: "DELETE /api/safety/roadside/[id]/violations/[violationId]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({
      success: true,
      inspection: roadsideInspectionWire(result.inspection, org.orgId),
    });
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.violation.DELETE", { orgId: org.orgId });
  }
}
