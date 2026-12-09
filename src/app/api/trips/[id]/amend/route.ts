import { NextRequest, NextResponse } from "next/server";
import { scheduleTripPlanNotification } from "@/lib/mobile/operations-notifications";
import { requireRole } from "@/lib/require-role";
import { tripAmendSchema } from "@/lib/trips/contract";
import { amendTrip } from "@/lib/trips/amend";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const input = parseOr400(tripAmendSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return amendTrip(tx, actor, id, input);
    });
    if (result.notification) scheduleTripPlanNotification(result.notification);
    return tripWriteResponse(result.write);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.amend.POST");
  }
}
