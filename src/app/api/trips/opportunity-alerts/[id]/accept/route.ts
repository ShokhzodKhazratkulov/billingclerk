import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripWriteResponse } from "@/lib/trips/http";
import { tripOpportunityAlertAcceptSchema } from "@/lib/trips/opportunity-watch-contract";
import { acceptTripOpportunityAlertTx } from "@/lib/trips/opportunity-watch-accept-server";
import {
  privateTripOpportunityResponse,
  TRIP_OPPORTUNITY_PRIVATE_HEADERS,
  tripOpportunityWatchErrorResponse,
} from "@/lib/trips/opportunity-watch-http";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripOpportunityResponse(actor);
  const input = parseOr400(
    tripOpportunityAlertAcceptSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateTripOpportunityResponse(input);
  try {
    const { id } = await params;
    const result = await withOrg(actor.orgId, (tx) =>
      acceptTripOpportunityAlertTx(tx, actor, id, input)
    );
    if (!result.ok) return privateTripOpportunityResponse(tripWriteResponse(result));
    return NextResponse.json(result.receipt, {
      headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS,
    });
  } catch (error) {
    return tripOpportunityWatchErrorResponse(
      error,
      "api.trips.opportunity-alerts.accept.POST"
    );
  }
}
