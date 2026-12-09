import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripOpportunityAlertListQuerySchema } from "@/lib/trips/opportunity-watch-contract";
import {
  privateTripOpportunityResponse,
  TRIP_OPPORTUNITY_PRIVATE_HEADERS,
  tripOpportunityWatchErrorResponse,
} from "@/lib/trips/opportunity-watch-http";
import { listTripOpportunityAlertsTx } from "@/lib/trips/opportunity-alert-list-server";

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripOpportunityResponse(actor);
  const query = parseOr400(
    tripOpportunityAlertListQuerySchema,
    Object.fromEntries(request.nextUrl.searchParams.entries())
  );
  if (query instanceof NextResponse) return privateTripOpportunityResponse(query);
  try {
    const result = await withOrg(
      actor.orgId,
      (tx) => listTripOpportunityAlertsTx(tx, actor.orgId, query),
      { isolationLevel: "RepeatableRead" }
    );
    return NextResponse.json(result, {
      headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS,
    });
  } catch (error) {
    return tripOpportunityWatchErrorResponse(
      error,
      "api.trips.opportunity-alerts.GET"
    );
  }
}
