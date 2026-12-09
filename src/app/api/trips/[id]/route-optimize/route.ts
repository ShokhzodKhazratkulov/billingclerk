import { NextRequest } from "next/server";
import {
  handleTripRouteGet,
  type TripRouteParams,
} from "@/lib/trips/route-api-server";
import { calculateTripRouteOptimization } from "@/lib/trips/route-optimization-server";

type Context = { params: TripRouteParams };

export async function GET(request: NextRequest, { params }: Context) {
  return handleTripRouteGet(request, params, {
    calculate: (source, signal) => calculateTripRouteOptimization(source, fetch, signal),
    captureScope: "api.trips.route-optimize.GET",
    failureMessage: "Failed to suggest a Trip route",
    // One Matrix request to compare orders, then one Directions request to
    // render the winning preview (optimization is capped at 25 points).
    providerRequestCost: () => 2,
  });
}
