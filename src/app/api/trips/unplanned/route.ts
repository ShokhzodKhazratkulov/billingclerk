import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { readUnplannedFreight } from "@/lib/trips/read";

export async function GET() {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const freight = await withOrg(
      actor.orgId,
      (tx) => readUnplannedFreight(tx, actor.orgId),
      { isolationLevel: "RepeatableRead" }
    );
    return NextResponse.json(freight);
  } catch (error) {
    captureError(error, { scope: "api.trips.unplanned.GET" });
    return NextResponse.json({ error: "Failed to fetch unplanned freight" }, { status: 500 });
  }
}
