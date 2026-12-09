import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { MAX_ALERT_WINDOW_DAYS } from "@/lib/compliance-shared";
import { fleetDocsAttentionByUnit, fleetSummaryCounts } from "@/lib/fleet/read";
import { maintenanceAttentionByUnit } from "@/lib/maintenance/schedules-read";
import { FLEET_READ_ROLES, fleetErrorResponse } from "@/lib/fleet/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fleet/summary — the /fleet KPI strip (FLT-9). Every number has ONE
 *  authority: unit counts from read.ts, documents due from listExpiringDocuments
 *  (scope="due", per-category lead days — the same reader the compliance
 *  badge uses, never a second "expiring" computation). */
export async function GET() {
  const org = await requireRole(FLEET_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const [counts, maintenance] = await withOrg(org.orgId, async (tx) => Promise.all([fleetSummaryCounts(tx, org.orgId), maintenanceAttentionByUnit(tx, org.orgId)]));
    const expiring = await listExpiringDocuments(org.orgId, {
      days: MAX_ALERT_WINDOW_DAYS,
      includeInactive: false,
      scope: "due",
    });
    const byUnit = Object.values(fleetDocsAttentionByUnit(expiring.rows));
    return NextResponse.json({
      ...counts,
      docsDue: byUnit.reduce((sum, d) => sum + d.due, 0),
      docsExpired: byUnit.reduce((sum, d) => sum + d.expired, 0),
      docsTruncated: expiring.truncated,
      maintenanceOverdue: Object.values(maintenance).reduce((n, m) => n + m.overdue, 0),
      maintenanceDueSoon: Object.values(maintenance).reduce((n, m) => n + m.dueSoon, 0),
    });
  } catch (error) {
    return fleetErrorResponse(error, "api.fleet.summary.GET", { orgId: org.orgId });
  }
}
