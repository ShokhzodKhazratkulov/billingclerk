import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripExperienceBatchSchema } from "@/lib/trips/experience-contract";
import {
  recordTripExperienceEventsTx,
  TripExperienceWriteError,
} from "@/lib/trips/experience-server";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", PRIVATE_NO_STORE["Cache-Control"]);
  return response;
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  const input = parseOr400(
    tripExperienceBatchSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateResponse(input);

  try {
    const receipt = await withOrg(actor.orgId, (tx) =>
      recordTripExperienceEventsTx(tx, actor, input)
    );
    return NextResponse.json(receipt, {
      status: receipt.recordedCount > 0 ? 201 : 200,
      headers: PRIVATE_NO_STORE,
    });
  } catch (error) {
    if (error instanceof TripExperienceWriteError) {
      return NextResponse.json(
        {
          error: error.message,
          code: `TRIP_EXPERIENCE_${error.code.toUpperCase()}`,
        },
        { status: 422, headers: PRIVATE_NO_STORE }
      );
    }
    captureError(error, { scope: "api.trips.experience-events.POST" });
    return NextResponse.json(
      { error: "Failed to record Trip experience events" },
      { status: 500, headers: PRIVATE_NO_STORE }
    );
  }
}
