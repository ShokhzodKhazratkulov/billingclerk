import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { recentDeliveries } from "@/lib/notifications/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/notifications/recent — the in-app bell: fired alerts of the last
 *  30 days (office roles; driver excluded — alerts name co-workers' documents). */
export async function GET() {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  try {
    const items = await withOrg(org.orgId, (tx) => recentDeliveries(tx, org.orgId));
    return NextResponse.json({ items });
  } catch (error) {
    captureError(error, { scope: "api.notifications.recent.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
