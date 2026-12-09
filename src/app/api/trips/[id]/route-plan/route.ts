import { NextRequest } from "next/server";
import {
  handleTripRouteGet,
  type TripRouteParams,
} from "@/lib/trips/route-api-server";
import {
  calculateTripRoutePlan,
} from "@/lib/trips/route-plan-server";
import { mapboxDirectionsRequestCount } from "@/lib/trips/mapbox-navigation-server";

type Context = { params: TripRouteParams };

export async function GET(request: NextRequest, { params }: Context) {
  return handleTripRouteGet(request, params, {
    calculate: (source, signal) => calculateTripRoutePlan(source, fetch, signal),
    captureScope: "api.trips.route-plan.GET",
    failureMessage: "Failed to calculate Trip route",
    providerRequestCost: (source) => Math.max(
      1,
      mapboxDirectionsRequestCount(source.points.length)
    ),
  });
}
