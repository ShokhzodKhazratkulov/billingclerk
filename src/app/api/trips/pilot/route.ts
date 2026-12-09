import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripPilotEventSchema } from "@/lib/trips/pilot-contract";
import { readTripPilotSummary } from "@/lib/trips/pilot";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";
import { tripWriteExceptionResponse } from "@/lib/trips/http";

export async function GET() {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const summary = await withOrg(actor.orgId, (tx) => readTripPilotSummary(tx, actor.orgId), {
      isolationLevel: "RepeatableRead",
    });
    return NextResponse.json(summary);
  } catch (error) {
    captureError(error, { scope: "api.trips.pilot.GET" });
    return NextResponse.json({ error: "Failed to load the Trip pilot" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(tripPilotEventSchema, await request.json().catch(() => null));
  if (input instanceof NextResponse) return input;
  try {
    const inserted = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return tx.tripPilotEvent.createMany({
        data: [{
          orgId: actor.orgId,
          userId: actor.userId,
          eventId: input.eventId,
          surface: input.surface,
        }],
        skipDuplicates: true,
      });
    });
    return NextResponse.json({ recorded: inserted.count === 1 }, { status: inserted.count === 1 ? 201 : 200 });
  } catch (error) {
    return tripWriteExceptionResponse(error, "api.trips.pilot.POST");
  }
}
