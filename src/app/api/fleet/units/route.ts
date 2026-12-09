import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { MAX_ALERT_WINDOW_DAYS } from "@/lib/compliance-shared";
import { fleetDocsAttentionByUnit, listFleetUnits } from "@/lib/fleet/read";
import { maintenanceAttentionByUnit } from "@/lib/maintenance/schedules-read";
import { FLEET_READ_ROLES, fleetErrorResponse } from "@/lib/fleet/route-support";
import { fleetUnitsQuerySchema } from "@/lib/fleet/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fleet/units?includeArchived=1 — the workspace list (FLT-9): every
 *  unit with its assigned drivers, open DVIR defects and documents due. The
 *  dispatch selector keeps its own thinner GET /api/fleet payload and key. */
export async function GET(request: NextRequest) {
  const org = await requireRole(FLEET_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(fleetUnitsQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const [units, maintenance] = await withOrg(org.orgId, async (tx) => Promise.all([listFleetUnits(tx, org.orgId, query), maintenanceAttentionByUnit(tx, org.orgId)]));
    const expiring = await listExpiringDocuments(org.orgId, {
      days: MAX_ALERT_WINDOW_DAYS,
      includeInactive: false,
      scope: "due",
    });
    const docs = fleetDocsAttentionByUnit(expiring.rows);
    const none = { due: 0, expired: 0 };
    const noPm = { overdue: 0, dueSoon: 0 };
    return NextResponse.json({
      trucks: units.trucks.map((t) => ({ ...t, docs: docs[`Truck:${t.id}`] ?? none, maintenance: maintenance[`Truck:${t.id}`] ?? noPm })),
      trailers: units.trailers.map((t) => ({ ...t, docs: docs[`Trailer:${t.id}`] ?? none, maintenance: maintenance[`Trailer:${t.id}`] ?? noPm })),
      docsTruncated: expiring.truncated,
    });
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.units.GET", { orgId: org.orgId });
  }
}
