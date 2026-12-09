import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { roadsideSummary } from "@/lib/register-summaries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/safety/roadside/summary — the register's KPI strip (the list's read grant; driver excluded). */
export async function GET() {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    return NextResponse.json(await withOrg(org.orgId, (tx) => roadsideSummary(tx, org.orgId)));
  } catch (error) {
    captureError(error, { scope: "api.safety.roadside.summary.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
