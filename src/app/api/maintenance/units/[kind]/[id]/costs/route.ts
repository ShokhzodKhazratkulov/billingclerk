import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { parseUnitKind } from "@/lib/fleet/route-support";
import { unitCostHistory } from "@/lib/maintenance/read";
import { WORK_ORDER_READ_ROLES, workOrderErrorResponse } from "@/lib/maintenance/route-support";
import { unitCostsQuerySchema } from "@/lib/maintenance/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/maintenance/units/[kind]/[id]/costs?months=12 — the unit's shop
 *  cost by month of completion (FLT-2′; the cost gate FLT-5 reads). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const org = await requireRole(WORK_ORDER_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const query = parseOr400(unitCostsQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const history = await withOrg(org.orgId, (tx) => unitCostHistory(tx, org.orgId, kind, id, query.months));
    return NextResponse.json(history);
  } catch (error) {
    return workOrderErrorResponse(error, "api.maintenance.unit.costs.GET", { orgId: org.orgId });
  }
}
