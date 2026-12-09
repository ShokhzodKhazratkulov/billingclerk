import { NextRequest, NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import {
  mobileTripRouteAssignmentIsCurrent,
  projectMobileTripRoute,
  readAssignedMobileTripRouteSource,
} from "@/lib/mobile/trip-route-server";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { mapboxDirectionsRequestCount } from "@/lib/trips/mapbox-navigation-server";
import {
  calculateTripRoutePlan,
  TripRoutePlanError,
} from "@/lib/trips/route-plan-server";
import {
  tripRouteErrorResponse,
  tripRouteExpectedVersion,
} from "@/lib/trips/route-api-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const PRIVATE_NO_STORE = "private, no-store";

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", PRIVATE_NO_STORE);
  return response;
}

function staleResponse(): NextResponse {
  return noStore(
    tripRouteErrorResponse(
      new TripRoutePlanError(
        "trip_route_stale",
        "This Trip changed while its route was loading. Refresh the current Trip."
      )
    )
  );
}

/** Driver-only road geometry; never returns customer economics or a Mapbox token. */
export async function GET(request: NextRequest, { params }: Context) {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return noStore(ctx);
  if (ctx.role !== "driver" || !ctx.driverId) {
    return noStore(
      NextResponse.json(
        { error: "Driver Trip access is required" },
        { status: 403 }
      )
    );
  }
  const expectedVersion = tripRouteExpectedVersion(request);
  if (expectedVersion == null) {
    return noStore(
      NextResponse.json(
        {
          error: "A valid Trip version is required.",
          code: "TRIP_ROUTE_VERSION_REQUIRED",
        },
        { status: 400 }
      )
    );
  }
  const { id: tripId } = await params;
  const actorBudgetKey = `${ctx.orgId}:${ctx.userId}`;
  try {
    for (const key of [ctx.orgId, actorBudgetKey]) {
      const limited = await checkRateLimit("tripRoute", key, 1);
      if (!limited.ok) return noStore(rateLimitedResponse(limited));
    }
    const identity = {
      orgId: ctx.orgId,
      driverId: ctx.driverId,
      tripId,
      expectedVersion,
    };
    const source = await readAssignedMobileTripRouteSource(identity);
    if (!source) {
      return noStore(
        NextResponse.json({ error: "Trip not found" }, { status: 404 })
      );
    }
    const requestCost = Math.max(
      1,
      mapboxDirectionsRequestCount(source.points.length)
    );
    const additionalCost = requestCost - 1;
    if (additionalCost > 0) {
      for (const key of [ctx.orgId, actorBudgetKey]) {
        const limited = await checkRateLimit(
          "tripRoute",
          key,
          additionalCost
        );
        if (!limited.ok) return noStore(rateLimitedResponse(limited));
      }
    }
    const plan = await calculateTripRoutePlan(source, fetch, request.signal);
    if (!(await mobileTripRouteAssignmentIsCurrent(identity))) {
      return staleResponse();
    }
    return noStore(NextResponse.json(projectMobileTripRoute(plan)));
  } catch (error) {
    if (error instanceof TripRoutePlanError) {
      return noStore(tripRouteErrorResponse(error));
    }
    captureError(error, {
      scope: "api.mobile.trips.route.GET",
      extra: { orgId: ctx.orgId, tripId },
    });
    return noStore(
      NextResponse.json(
        { error: "Failed to calculate this Trip route" },
        { status: 500 }
      )
    );
  }
}
