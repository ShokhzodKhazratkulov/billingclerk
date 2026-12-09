import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { buildDriverDayTrip } from "@/lib/trips/builder";
import { readTripBuilderCandidates } from "@/lib/trips/builder-read";
import { tripBuilderCreateSchema, tripBuilderQuerySchema } from "@/lib/trips/contract";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { captureError } from "@/lib/observe";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  try {
    const query = parseOr400(
      tripBuilderQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams.entries())
    );
    if (query instanceof NextResponse) return privateResponse(query);
    const result = await withOrg(actor.orgId, (tx) =>
      readTripBuilderCandidates(tx, actor.orgId, query)
    );
    return result
      ? NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } })
      : NextResponse.json(
          { error: "Driver not found" },
          { status: 404, headers: { "Cache-Control": "private, no-store" } }
        );
  } catch (error) {
    captureError(error, { scope: "api.trips.builder.GET" });
    return NextResponse.json(
      { error: "Failed to load the driver-day proposal" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  try {
    const input = parseOr400(tripBuilderCreateSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return privateResponse(input);
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return buildDriverDayTrip(tx, actor, input);
    });
    return privateResponse(tripWriteResponse(result, 201));
  } catch (error) {
    return privateResponse(tripWriteExceptionResponse(error, "api.trips.builder.POST"));
  }
}
