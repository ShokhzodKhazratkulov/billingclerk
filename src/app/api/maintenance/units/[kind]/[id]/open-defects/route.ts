import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { parseUnitKind } from "@/lib/fleet/route-support";
import { listOpenDefectsForUnit } from "@/lib/maintenance/read";
import { WORK_ORDER_READ_ROLES, workOrderErrorResponse } from "@/lib/maintenance/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/maintenance/units/[kind]/[id]/open-defects — the defect picker:
 *  open DVIR defects for the unit not yet on any work order. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const org = await requireRole(WORK_ORDER_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const items = await withOrg(org.orgId, (tx) => listOpenDefectsForUnit(tx, org.orgId, kind, id));
    return NextResponse.json({ items });
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.unit.openDefects.GET", { orgId: org.orgId });
  }
}
