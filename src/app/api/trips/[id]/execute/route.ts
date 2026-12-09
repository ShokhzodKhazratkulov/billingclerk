import { NextRequest, NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { tripExecutionSchema } from "@/lib/trips/contract";
import { executeTripCommand } from "@/lib/trips/execute";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!["owner", "admin", "dispatcher", "driver"].includes(actor.role)) {
    return NextResponse.json({ error: "Only dispatch or the assigned driver can advance a Trip." }, { status: 403 });
  }
  try {
    const input = parseOr400(tripExecutionSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return input;
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return executeTripCommand(tx, actor, id, input);
    });
    return tripWriteResponse(result);
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.execute.POST");
  }
}
