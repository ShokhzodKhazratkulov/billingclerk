import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { unitFuelSummary } from "@/lib/fuel/read";
import { FUEL_READ_ROLES, fuelErrorResponse } from "@/lib/fuel/route-support";
import { fuelSummaryQuerySchema } from "@/lib/fuel/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fuel/units/[id]/summary?months=12 — gallons, cost, average price
 *  and MPG from the odometer span, for one truck. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(FUEL_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const query = parseOr400(fuelSummaryQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const summary = await withOrg(org.orgId, (tx) => unitFuelSummary(tx, org.orgId, id, query.months));
    return NextResponse.json(summary);
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.unit.summary.GET", { orgId: org.orgId });
  }
}
