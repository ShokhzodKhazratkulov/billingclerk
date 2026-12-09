import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { transitionInspection } from "@/lib/roadside/write";
import { roadsideCertifySchema } from "@/lib/roadside/validation";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire, roadsideJsonBody } from "@/lib/roadside/route-support";

// POST certify-correction (ARCH-SPEC-tree2 §6 row 8). admin|dispatcher. The
// writer stamps correctedAt + certifiedByEmail (SNAPSHOTTED from the session,
// D-1 — never a user id resolved later, C-63) and freezes violations and the
// header from here on (C-30). Preconditions (every violation corrected,
// at least one violation) are the writer's, not this route's.

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await roadsideJsonBody(request, { allowEmpty: true });
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(roadsideCertifySchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await transitionInspection(tx, org.orgId, id, "certify", org.email, parsed.certificationNote);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "roadside.certify",
          entityType: "RoadsideInspection",
          entityId: id,
          changes: { after: { status: write.inspection.status, correctedAt: write.inspection.correctedAt, certifiedByEmail: write.inspection.certifiedByEmail } },
          route: "POST /api/safety/roadside/[id]/certify",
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
    return roadsideErrorResponse(error, "api.safety.roadside.certify.POST", { orgId: org.orgId });
  }
}
