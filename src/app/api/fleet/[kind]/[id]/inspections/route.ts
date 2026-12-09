import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { listUnitInspections } from "@/lib/fleet/read";
import { FLEET_READ_ROLES, fleetErrorResponse, parseUnitKind } from "@/lib/fleet/route-support";
import { unitInspectionsQuerySchema } from "@/lib/fleet/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ kind: string; id: string }> };

/** GET /api/fleet/[kind]/[id]/inspections?days=90 — the unit's DVIR history
 *  (summary rows; the driver-scoped mobile history is a different route). */
export async function GET(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FLEET_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { kind: rawKind, id } = await params;
    const kind = parseUnitKind(rawKind);
    if (kind instanceof NextResponse) return kind;
    const query = parseOr400(unitInspectionsQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const page = await withOrg(org.orgId, (tx) => listUnitInspections(tx, org.orgId, kind, id, query));
    return NextResponse.json(page);
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.unit.inspections.GET", { orgId: org.orgId });
  }
}
