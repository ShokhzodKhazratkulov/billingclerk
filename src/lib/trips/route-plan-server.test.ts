import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { analyzeTripCapacity } from "./capacity";
import {
  calculateTripRoutePlan,
  type TripRouteSource,
} from "./route-plan-server";
import type { TripRoutePoint } from "./route-plan";

const originalMapboxToken = process.env.MAPBOX_TOKEN;
const originalPublicToken = process.env.MAPBOX_PUBLIC_TOKEN;

function routePoint(index: number, coordinates = true): TripRoutePoint {
  return {
    id: `stop-${index}`,
    kind: "stop",
    sequence: index + 1,
    label: `Stop ${index + 1}`,
    address: `${index + 1} Main St`,
    purpose: index === 0 ? "Pickup" : "Delivery",
    latitude: coordinates ? 35 + index / 10 : null,
    longitude: coordinates ? -90 - index / 10 : null,
    loadIds: ["load-1"],
  };
}

function source(points: TripRoutePoint[]): TripRouteSource {
  const movements = points.length >= 2
    ? [{
        id: "movement-1",
        vehicleId: "vehicle-1",
        pickupStopId: points[0].id,
        deliveryStopId: points.at(-1)!.id,
        capacityUnits: 1,
      }]
    : [];
  return {
    tripId: "trip-1",
    tripVersion: 7,
    sourceFingerprint: "a".repeat(64),
    status: "Planning",
    points,
    allStopIds: points.map(({ id }) => id),
    capacity: analyzeTripCapacity(
      points.map(({ id, sequence }) => ({ id, sequence })),
      movements,
      2
    ),
    movements,
    nominalCapacity: 2,
    grossCents: 50_000,
    driverPayEnabled: true,
    policy: { id: "policy-1", basis: "PerMile", perMileCents: 100 },
    compensationContext: { loadCount: 1, vehicleCount: 1, stopCount: points.length },
  };
}

function mapboxResponse(pointCount: number) {
  return {
    code: "Ok",
    routes: [{
      distance: (pointCount - 1) * 160_934.4,
      duration: (pointCount - 1) * 6_000,
      legs: Array.from({ length: pointCount - 1 }, (_, index) => ({
        distance: 160_934.4,
        duration: 6_000,
        steps: [{
          distance: 160_934.4,
          duration: 6_000,
          geometry: {
            type: "LineString",
            coordinates: [[-90 - index / 10, 35 + index / 10], [-90 - (index + 1) / 10, 35 + (index + 1) / 10]],
          },
        }],
      })),
    }],
  };
}

beforeEach(() => {
  process.env.MAPBOX_TOKEN = "sk.server-test";
  delete process.env.MAPBOX_PUBLIC_TOKEN;
});

afterEach(() => {
  if (originalMapboxToken == null) delete process.env.MAPBOX_TOKEN;
  else process.env.MAPBOX_TOKEN = originalMapboxToken;
  if (originalPublicToken == null) delete process.env.MAPBOX_PUBLIC_TOKEN;
  else process.env.MAPBOX_PUBLIC_TOKEN = originalPublicToken;
  vi.restoreAllMocks();
});

describe("calculateTripRoutePlan", () => {
  it("fails visibly on missing coordinates without calling Mapbox", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const plan = await calculateTripRoutePlan(
      source([routePoint(0, false), routePoint(1)]),
      fetcher
    );

    expect(plan).toMatchObject({
      status: "incomplete",
      reason: "coordinates_missing",
      missingPoints: [{ id: "stop-0", reason: "coordinates_missing" }],
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails visibly when fewer than two route points exist", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const plan = await calculateTripRoutePlan(source([routePoint(0)]), fetcher);

    expect(plan).toMatchObject({
      status: "incomplete",
      reason: "not_enough_points",
      missingPoints: [],
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses server-side Directions and never exposes an sk token", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(mapboxResponse(2))
    );
    const plan = await calculateTripRoutePlan(
      source([routePoint(0), routePoint(1)]),
      fetcher
    );

    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") throw new Error("expected a ready plan");
    expect(plan.sourceFingerprint).toBe("a".repeat(64));
    expect(plan.map.publicToken).toBeNull();
    expect(plan.metrics.totalMiles).toBe(100);
    expect(plan.economics).toMatchObject({
      grossCents: 50_000,
      projectedDriverPayCents: 10_000,
      projectedContributionCents: 40_000,
      grossPerMileCents: 500,
      contributionPerMileCents: 400,
    });
    const requestUrl = String(fetcher.mock.calls[0][0]);
    expect(requestUrl).toContain("/directions/v5/mapbox/driving/");
    expect(requestUrl).toContain("access_token=sk.server-test");
  });

  it("exposes only an explicit public pk token to the map canvas", async () => {
    process.env.MAPBOX_PUBLIC_TOKEN = "pk.public-test";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(mapboxResponse(2))
    );
    const plan = await calculateTripRoutePlan(
      source([routePoint(0), routePoint(1)]),
      fetcher
    );

    expect(plan.map.publicToken).toBe("pk.public-test");
  });

  it("chunks routes above Mapbox's 25-coordinate limit without dropping a leg", async () => {
    const points = Array.from({ length: 26 }, (_, index) => routePoint(index));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const coordinatePath = new URL(String(input)).pathname.split("/").at(-1)!;
      return Response.json(mapboxResponse(coordinatePath.split(";").length));
    });
    const plan = await calculateTripRoutePlan(source(points), fetcher);

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") throw new Error("expected a ready plan");
    expect(plan.legs).toHaveLength(25);
    expect(plan.metrics.totalMiles).toBe(2_500);
  });

  it("rejects incomplete Mapbox output instead of drawing a straight-line fiction", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ code: "Ok", routes: [{ distance: 1, duration: 1, legs: [] }] })
    );

    await expect(calculateTripRoutePlan(
      source([routePoint(0), routePoint(1)]),
      fetcher
    )).rejects.toMatchObject({
      code: "mapbox_invalid_response",
    });
  });

  it("rejects a leg whose road geometry is missing", async () => {
    const response = mapboxResponse(2);
    response.routes[0].legs[0].steps = [];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response));

    await expect(calculateTripRoutePlan(
      source([routePoint(0), routePoint(1)]),
      fetcher
    )).rejects.toMatchObject({
      code: "mapbox_invalid_response",
    });
  });

  it("withholds yield when gross allocation is incomplete", async () => {
    const trip = source([routePoint(0), routePoint(1)]);
    trip.grossCents = null;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(mapboxResponse(2))
    );

    const plan = await calculateTripRoutePlan(trip, fetcher);

    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") throw new Error("expected a ready plan");
    expect(plan.economics).toMatchObject({
      grossCents: null,
      grossPerMileCents: null,
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      unavailableReason: "Allocate every load before calculating Trip yield.",
    });
  });

  it("explains when organization Trip pay is disabled", async () => {
    const trip = source([routePoint(0), routePoint(1)]);
    trip.driverPayEnabled = false;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(mapboxResponse(2))
    );

    const plan = await calculateTripRoutePlan(trip, fetcher);

    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") throw new Error("expected a ready plan");
    expect(plan.economics).toMatchObject({
      grossPerMileCents: 500,
      projectedDriverPayCents: null,
      unavailableReason: "Trip pay estimates are not enabled for this organization.",
    });
  });

  it("explains a missing driver pay policy", async () => {
    const trip = source([routePoint(0), routePoint(1)]);
    trip.policy = null;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(mapboxResponse(2))
    );

    const plan = await calculateTripRoutePlan(trip, fetcher);

    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") throw new Error("expected a ready plan");
    expect(plan.economics.unavailableReason).toBe(
      "Add a Trip pay policy for this driver to calculate contribution."
    );
  });

  it("defers Manual driver pay to closeout instead of inventing an amount", async () => {
    const trip = source([routePoint(0), routePoint(1)]);
    trip.policy = { id: "manual-policy", basis: "Manual" };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(mapboxResponse(2))
    );

    const plan = await calculateTripRoutePlan(trip, fetcher);

    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") throw new Error("expected a ready plan");
    expect(plan.economics).toMatchObject({
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payBasis: "Manual",
      unavailableReason: "Manual Trip pay is entered during closeout.",
    });
  });
});
