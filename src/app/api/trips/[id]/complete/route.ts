import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { completeTrip } from "@/lib/trips/complete";
import { tripCompleteSchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const input = parseOr400(tripCompleteSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return completeTrip(tx, actor, id, input);
    });
    return tripWriteResponse(result);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.complete.POST");
  }
}
