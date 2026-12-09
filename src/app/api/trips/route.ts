import { NextRequest, NextResponse } from "next/server";
import { parseOr400 } from "@/lib/validation";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { createTripWireInputSchema, tripListQuerySchema } from "@/lib/trips/contract";
import { createTripFromWire } from "@/lib/trips/create";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { readTripList } from "@/lib/trips/read";
import { captureError } from "@/lib/observe";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  try {
    const query = parseOr400(
      tripListQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams.entries())
    );
    if (query instanceof NextResponse) return privateResponse(query);
    const trips = await withOrg(actor.orgId, (tx) => readTripList(tx, actor.orgId, query));
    return NextResponse.json(trips, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    captureError(error, { scope: "api.trips.GET" });
    return NextResponse.json(
      { error: "Failed to fetch Trips" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  try {
    const input = parseOr400(createTripWireInputSchema, await request.json().catch(() => null));
    if (input instanceof NextResponse) return privateResponse(input);
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return createTripFromWire(tx, actor, input);
    });
    return privateResponse(tripWriteResponse(result, 201));
  } catch (error) {
    return privateResponse(tripWriteExceptionResponse(error, "api.trips.POST"));
  }
}
