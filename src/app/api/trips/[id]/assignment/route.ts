import { NextRequest, NextResponse } from "next/server";
import { parseOr400 } from "@/lib/validation";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { assignTripResources } from "@/lib/trips/assignment";
import { tripAssignmentSchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const input = parseOr400(tripAssignmentSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return assignTripResources(tx, actor, id, input);
    });
    return tripWriteResponse(result);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.assignment.PUT");
  }
}
