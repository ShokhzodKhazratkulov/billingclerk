import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listInspections } from "@/lib/roadside/read";
import { createInspection } from "@/lib/roadside/write";
import { roadsideInspectionCreateSchema, roadsideListQuerySchema } from "@/lib/roadside/validation";
import { refusalResponse, roadsideErrorResponse, roadsideInspectionWire, roadsideJsonBody } from "@/lib/roadside/route-support";

// The roadside register (SAF-5, ARCH-SPEC-tree2 §6 rows 1-2). GET
// admin|dispatcher|accountant|readonly — `driver` deliberately excluded (a
// driver-role web session must not list every co-worker's citations). POST
// admin|dispatcher. Every schema is .strict(): a body naming outOfService /
// totalFineCents / status 400s (C-2), never a silently dropped key.

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(roadsideListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (parsed instanceof NextResponse) return parsed;
    const page = await withOrg(org.orgId, (tx) => listInspections(tx, org.orgId, parsed));
    return NextResponse.json({
      ...page,
      items: page.items.map((inspection) =>
        roadsideInspectionWire(inspection, org.orgId)
      ),
    });
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.GET", { orgId: org.orgId });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await roadsideJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(roadsideInspectionCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await createInspection(tx, org.orgId, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "roadside.create",
          entityType: "RoadsideInspection",
          entityId: write.inspection.id,
          changes: { reportNumber: write.inspection.reportNumber, level: write.inspection.level, driverId: write.inspection.driverId },
          route: "POST /api/safety/roadside",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json(
      { inspection: roadsideInspectionWire(result.inspection, org.orgId) },
      { status: 201 }
    );
  } catch (error) {
    return roadsideErrorResponse(error, "api.safety.roadside.POST", { orgId: org.orgId });
  }
}
