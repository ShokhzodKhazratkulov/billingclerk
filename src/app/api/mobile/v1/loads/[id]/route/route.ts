import { NextRequest, NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { mapboxDirections } from "@/lib/trips/mapbox-navigation-server";
import type { RoutableTripRoutePoint } from "@/lib/trips/route-plan";
import { TripRoutePlanError } from "@/lib/trips/route-plan-error";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const CACHE_HEADER = "private, max-age=3600";

function setCache(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", CACHE_HEADER);
  return response;
}

function isValidCoordinate(lat: number | null, lng: number | null): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

export async function GET(request: NextRequest, { params }: Context) {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return ctx;

  const { id: loadId } = await params;
  const actorBudgetKey = `${ctx.orgId}:${ctx.userId}`;

  try {
    for (const key of [ctx.orgId, actorBudgetKey]) {
      const limited = await checkRateLimit("tripRoute", key, 1);
      if (!limited.ok) return rateLimitedResponse(limited);
    }

    const load = await withOrg(ctx.orgId, async (tx) => {
      return tx.load.findFirst({
        where: {
          id: loadId,
          orgId: ctx.orgId,
          ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
        },
        select: {
          id: true,
          origin: true,
          destination: true,
          originLat: true,
          originLng: true,
          destLat: true,
          destLng: true,
        },
      });
    });

    if (!load) {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }

    if (
      !isValidCoordinate(load.originLat, load.originLng) ||
      !isValidCoordinate(load.destLat, load.destLng)
    ) {
      return setCache(
        NextResponse.json({
          status: "incomplete",
          loadId: load.id,
          reason: "missing_coordinates",
          distanceMeters: null,
          durationSeconds: null,
          coordinates: [],
        })
      );
    }

    const originPoint: RoutableTripRoutePoint = {
      id: `origin:${load.id}`,
      kind: "start-anchor",
      sequence: 1,
      label: load.origin,
      address: null,
      purpose: "Pickup",
      latitude: load.originLat!,
      longitude: load.originLng!,
      loadIds: [load.id],
    };

    const destPoint: RoutableTripRoutePoint = {
      id: `dest:${load.id}`,
      kind: "end-anchor",
      sequence: 2,
      label: load.destination,
      address: null,
      purpose: "Delivery",
      latitude: load.destLat!,
      longitude: load.destLng!,
      loadIds: [load.id],
    };

    const legs = await mapboxDirections(
      [originPoint, destPoint],
      fetch,
      request.signal
    );

    const leg = legs[0];
    return setCache(
      NextResponse.json({
        status: "ready",
        loadId: load.id,
        distanceMeters: leg?.distanceMeters ?? null,
        durationSeconds: leg?.durationSeconds ?? null,
        coordinates: leg?.geometry ?? [],
      })
    );
  } catch (error) {
    if (error instanceof TripRoutePlanError) {
      return NextResponse.json(
        {
          status: "failed",
          loadId,
          code: error.code,
          error: error.message,
          coordinates: [],
        },
        { status: 502 }
      );
    }
    captureError(error, {
      scope: "api.mobile.loads.route.GET",
      extra: { orgId: ctx.orgId, loadId },
    });
    return NextResponse.json(
      { error: "Failed to calculate road route for this load", coordinates: [] },
      { status: 500 }
    );
  }
}
