import { NextRequest, NextResponse } from "next/server";
import { parseOr400 } from "@/lib/validation";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { scheduleTripPlanNotification } from "@/lib/mobile/operations-notifications";
import { cancelTrip } from "@/lib/trips/cancel";
import { tripCancelSchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { takeTripFeatureLock } from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const input = parseOr400(tripCancelSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      // Rollback remains available after the kill switch, but serializes with
      // the settings flip so disabling returns with no in-flight Trip mutation.
      await takeTripFeatureLock(tx, actor.orgId);
      return cancelTrip(tx, actor, id, input);
    });
    if (result.notification) scheduleTripPlanNotification(result.notification);
    return tripWriteResponse(result.write);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.cancel.POST");
  }
}
