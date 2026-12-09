import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { readTripDetail } from "@/lib/trips/read";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const { id } = await params;
    const trip = await withOrg(actor.orgId, (tx) => readTripDetail(tx, actor.orgId, id), {
      isolationLevel: "RepeatableRead",
    });
    if (!trip) return NextResponse.json({ error: "Trip not found" }, { status: 404 });
    return NextResponse.json(trip);
  } catch (error) {
    captureError(error, { scope: "api.trips.detail.GET" });
    return NextResponse.json({ error: "Failed to fetch Trip" }, { status: 500 });
  }
}
