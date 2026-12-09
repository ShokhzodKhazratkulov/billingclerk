import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { buildDriverActivity } from "@/lib/driver-activity";

// The ship.cars-style per-driver activity feed, DERIVED from loads — there is no
// activity table. Org-session read (matches the drivers route GET). The pure
// assembly (loads → events) lives in lib/driver-activity so it's node-testable;
// this route only fetches the org-scoped rows and hands them over.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** GET ?driverId=&limit= — newest-first pickup/delivery events for one driver. */
export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const params = new URL(request.url).searchParams;
    const driverId = params.get("driverId");
    if (!driverId) {
      return NextResponse.json({ error: "driverId required" }, { status: 400 });
    }
    const rawLimit = Number(params.get("limit"));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
      : DEFAULT_LIMIT;

    // Only loads that actually carry a schedule date can produce an event, so
    // filter to those at the DB (skips settled/manual loads with no dates) and
    // select just the fields the feed reads.
    const loads = await withOrg(org.orgId, (tx) =>
      tx.load.findMany({
        where: {
          driverId,
          orgId: org.orgId,
        },
        select: {
          id: true,
          loadNumber: true,
          origin: true,
          destination: true,
          pickupDate: true,
          deliveryDate: true,
          status: true,
          driverWorkflow: { select: { inTransitAt: true, completedAt: true } },
          tripLoads: { where: { removedAt: null }, select: {
            movements: { where: { removedAt: null }, select: { pickedUpAt: true, deliveredAt: true } },
          } },
        },
      })
    );

    return NextResponse.json(buildDriverActivity(loads, limit));
  } catch (error) {
    captureError(error, { scope: "api.drivers.activity.GET" });
    return NextResponse.json({ error: "Failed to fetch activity" }, { status: 500 });
  }
}
