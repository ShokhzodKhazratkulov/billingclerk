import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { addViolation } from "@/lib/roadside/write";
import { roadsideViolationCreateSchema } from "@/lib/roadside/validation";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire, roadsideJsonBody } from "@/lib/roadside/route-support";

// POST one violation line onto an Open inspection (ARCH-SPEC-tree2 §6 row 5).
// admin|dispatcher. fineCents is INTEGER CENTS on the wire (a dollar string
// is a 400, C-5); the parent's outOfService/totalFineCents come back
// RECOMPUTED by the writer under the row lock (C-2) — the response carries
// the fresh inspection so the client never types the rollup. Every
// violation audit row is logged against the INSPECTION (entityType
// RoadsideInspection) with the violation id inside `changes` (§5.7).

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await roadsideJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(roadsideViolationCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await addViolation(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "roadside.violation.add",
          entityType: "RoadsideInspection",
          entityId: id,
          changes: {
            violationId: write.violation.id,
            after: { section: write.violation.section, unitType: write.violation.unitType, outOfService: write.violation.outOfService, fineCents: write.violation.fineCents },
            rollup: { outOfService: write.inspection.outOfService, totalFineCents: write.inspection.totalFineCents },
          },
          route: "POST /api/safety/roadside/[id]/violations",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json(
      {
        violation: result.violation,
        inspection: roadsideInspectionWire(result.inspection, org.orgId),
      },
      { status: 201 }
    );
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.violations.POST", { orgId: org.orgId });
  }
}
