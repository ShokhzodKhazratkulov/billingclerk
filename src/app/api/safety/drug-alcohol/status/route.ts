import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { driverStatuses } from "@/lib/drug-alcohol/read";
import { DA_ROLES, auditRead, daErrorResponse } from "@/lib/drug-alcohol/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/safety/drug-alcohol/status — every active driver's D&A status
 *  (a DISPLAY verdict, C-52: nothing is enforced by it) plus the counts the
 *  KPI strip shows. Admin only; the read is audited. */
export async function GET(request: NextRequest) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const summary = await withOrg(org.orgId, async (tx) => {
      await auditRead(tx, org, request, "status", { scope: "active-drivers" });
      return driverStatuses(tx, org.orgId);
    });
    return NextResponse.json(summary);
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.status.GET", { orgId: org.orgId });
  }
}
