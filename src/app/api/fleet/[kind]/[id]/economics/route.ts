import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { unitEconomics } from "@/lib/fleet/economics-read";
import { FLEET_READ_ROLES, fleetErrorResponse, parseUnitKind } from "@/lib/fleet/route-support";
import { economicsQuerySchema } from "@/lib/fleet/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ kind: string; id: string }> };

/** GET /api/fleet/[kind]/[id]/economics?from&to — one unit's row of the same
 *  fold the fleet-wide route uses (FLT-5); 404 outside the org. */
export async function GET(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FLEET_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const query = parseOr400(economicsQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const row = await withOrg(org.orgId, (tx) => unitEconomics(tx, org.orgId, kind, id, query));
    if (!row) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ row });
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.unit.economics.GET", { orgId: org.orgId });
  }
}
