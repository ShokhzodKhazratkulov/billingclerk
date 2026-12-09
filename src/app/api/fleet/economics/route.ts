import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { fleetEconomics } from "@/lib/fleet/economics-read";
import { FLEET_READ_ROLES, fleetErrorResponse } from "@/lib/fleet/route-support";
import { economicsQuerySchema } from "@/lib/fleet/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fleet/economics?from=YYYY-MM-DD&to=YYYY-MM-DD — per-unit revenue,
 *  miles, driver pay, fuel, maintenance, margin, RPM/CPM/MPG for the window,
 *  plus the Unattributed bucket and fleet totals (FLT-5). Read-only; nothing
 *  is stored. */
export async function GET(request: NextRequest) {
  const org = await requireRole(FLEET_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(economicsQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const result = await withOrg(org.orgId, (tx) => fleetEconomics(tx, org.orgId, query));
    return NextResponse.json(result);
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.economics.GET", { orgId: org.orgId });
  }
}
