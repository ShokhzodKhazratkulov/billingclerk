import { NextRequest, NextResponse } from "next/server";
import { parseOr400 } from "@/lib/validation";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { tripLoadMutationSchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { addLoadToTrip, removeLoadFromTrip } from "@/lib/trips/membership";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

async function mutate(request: NextRequest, context: Context, remove: boolean) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const input = parseOr400(tripLoadMutationSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await context.params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return remove
        ? removeLoadFromTrip(tx, actor, id, input)
        : addLoadToTrip(tx, actor, id, input);
    });
    return tripWriteResponse(result);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.loads");
  }
}

export function POST(request: NextRequest, context: Context) {
  return mutate(request, context, false);
}

export function DELETE(request: NextRequest, context: Context) {
  return mutate(request, context, true);
}
