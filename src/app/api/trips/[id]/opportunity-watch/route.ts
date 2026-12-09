import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import {
  tripOpportunityWatchDisableSchema,
  tripOpportunityWatchPutSchema,
} from "@/lib/trips/opportunity-watch-contract";
import {
  privateTripOpportunityResponse,
  TRIP_OPPORTUNITY_PRIVATE_HEADERS,
  tripOpportunityWatchErrorResponse,
} from "@/lib/trips/opportunity-watch-http";
import {
  disableTripOpportunityWatchTx,
  putTripOpportunityWatchTx,
  readTripOpportunityWatchTx,
} from "@/lib/trips/opportunity-watch-server";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripOpportunityResponse(actor);
  try {
    const { id } = await params;
    const watch = await withOrg(actor.orgId, (tx) =>
      readTripOpportunityWatchTx(tx, actor.orgId, id)
    );
    return NextResponse.json(
      { watch },
      { headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS }
    );
  } catch (error) {
    return tripOpportunityWatchErrorResponse(
      error,
      "api.trips.opportunity-watch.GET"
    );
  }
}

export async function PUT(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripOpportunityResponse(actor);
  const input = parseOr400(
    tripOpportunityWatchPutSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateTripOpportunityResponse(input);
  try {
    const { id } = await params;
    const watch = await withOrg(actor.orgId, (tx) =>
      putTripOpportunityWatchTx(tx, actor, id, input)
    );
    return NextResponse.json(watch, {
      status: input.expectedVersion === null ? 201 : 200,
      headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS,
    });
  } catch (error) {
    return tripOpportunityWatchErrorResponse(
      error,
      "api.trips.opportunity-watch.PUT"
    );
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripOpportunityResponse(actor);
  const input = parseOr400(
    tripOpportunityWatchDisableSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateTripOpportunityResponse(input);
  try {
    const { id } = await params;
    const watch = await withOrg(actor.orgId, (tx) =>
      disableTripOpportunityWatchTx(tx, actor, id, input.expectedVersion)
    );
    return NextResponse.json(watch, {
      headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS,
    });
  } catch (error) {
    return tripOpportunityWatchErrorResponse(
      error,
      "api.trips.opportunity-watch.DELETE"
    );
  }
}
