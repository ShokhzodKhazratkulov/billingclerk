import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripOpportunityAlertActionSchema } from "@/lib/trips/opportunity-watch-contract";
import {
  privateTripOpportunityResponse,
  TRIP_OPPORTUNITY_PRIVATE_HEADERS,
  tripOpportunityWatchErrorResponse,
} from "@/lib/trips/opportunity-watch-http";
import { dismissTripOpportunityAlertTx } from "@/lib/trips/opportunity-watch-server";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripOpportunityResponse(actor);
  const input = parseOr400(
    tripOpportunityAlertActionSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateTripOpportunityResponse(input);
  try {
    const { id } = await params;
    const receipt = await withOrg(actor.orgId, (tx) =>
      dismissTripOpportunityAlertTx(tx, actor, id, input.expectedVersion)
    );
    return NextResponse.json(receipt, {
      headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS,
    });
  } catch (error) {
    return tripOpportunityWatchErrorResponse(
      error,
      "api.trips.opportunity-alerts.dismiss.POST"
    );
  }
}
