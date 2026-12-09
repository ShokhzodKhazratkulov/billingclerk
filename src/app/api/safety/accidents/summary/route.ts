import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { ACCIDENT_VIEW_ROLES } from "../route-support";
import { accidentsSummary } from "@/lib/register-summaries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/safety/accidents/summary — the register's KPI strip (same grant as the list). */
export async function GET() {
  const org = await requireRole(ACCIDENT_VIEW_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    return NextResponse.json(await withOrg(org.orgId, (tx) => accidentsSummary(tx, org.orgId)));
  } catch (error) {
    captureError(error, { scope: "api.safety.accidents.summary.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
