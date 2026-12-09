import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { MAX_ALERT_WINDOW_DAYS } from "@/lib/compliance-shared";
import { complianceSummaryTx } from "@/lib/register-summaries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/compliance/summary — the /compliance KPI strip. Documents due
 *  come from listExpiringDocuments (scope "due", the badge's own reader);
 *  maintenance and insurance from their attention readers. */
export async function GET() {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const [inTx, expiring] = await Promise.all([
      withOrg(org.orgId, (tx) => complianceSummaryTx(tx, org.orgId)),
      listExpiringDocuments(org.orgId, { days: MAX_ALERT_WINDOW_DAYS, includeInactive: false, scope: "due" }),
    ]);
    const docsExpired = expiring.rows.filter((r) => r.daysLeft < 0).length;
    return NextResponse.json({ ...inTx, docsDue: expiring.rows.length - docsExpired, docsExpired, docsTruncated: expiring.truncated });
  } catch (error) {
    captureError(error, { scope: "api.compliance.summary.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
