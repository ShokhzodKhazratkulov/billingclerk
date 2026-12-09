import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripPlanUpdateSchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { updateTripPlan } from "@/lib/trips/plan-update";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function PUT(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  const input = parseOr400(
    tripPlanUpdateSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateResponse(input);
  const { id } = await params;
  try {
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return updateTripPlan(tx, actor, id, input);
    });
    return privateResponse(tripWriteResponse(result));
  } catch (error) {
    return privateResponse(tripWriteExceptionResponse(error, "api.trips.plan.PUT"));
  }
}
