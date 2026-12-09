import { NextRequest, NextResponse } from "next/server";
import { scheduleTripPlanNotification } from "@/lib/mobile/operations-notifications";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripReleaseSchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";
import { releaseTrip } from "@/lib/trips/release";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const input = parseOr400(tripReleaseSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return releaseTrip(tx, actor, id, input);
    });
    if (result.notification) scheduleTripPlanNotification(result.notification);
    return tripWriteResponse(result.write);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.release.POST");
  }
}
