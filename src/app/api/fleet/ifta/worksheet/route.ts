import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { iftaWorksheet } from "@/lib/ifta/read";
import { iftaQuarterQuerySchema } from "@/lib/ifta/validation";
import type { QuarterKey } from "@/lib/ifta/vocabulary";
import { IFTA_READ_ROLES, iftaErrorResponse } from "@/lib/ifta/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fleet/ifta/worksheet?quarter=YYYY-Qn — the quarter's worksheet:
 *  entered miles and ledger gallons by jurisdiction, fleet MPG, taxable and
 *  net gallons. No tax rates: a worksheet, not a filing. */
export async function GET(request: NextRequest) {
  const org = await requireRole(IFTA_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(iftaQuarterQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const worksheet = await withOrg(org.orgId, (tx) => iftaWorksheet(tx, org.orgId, query.quarter as QuarterKey));
    return NextResponse.json(worksheet);
  } catch (error) {
    return iftaErrorResponse(error, "api.fleet.ifta.worksheet.GET", { orgId: org.orgId });
  }
}
