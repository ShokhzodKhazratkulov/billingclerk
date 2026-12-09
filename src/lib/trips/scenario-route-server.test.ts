import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { TripScenarioPreview } from "./scenario-contract";
import { analyzeTripCapacity } from "./capacity";
import { buildTripScenarioPlan } from "./scenario-plan";
import {
  calculateTripScenarioRoute,
  tripScenarioRouteProviderRequestCost,
  type TripScenarioRouteSource,
} from "./scenario-route-server";
import type { TripCompensationPolicyInput } from "./types";

const originalMapboxToken = process.env.MAPBOX_TOKEN;
const originalPublicToken = process.env.MAPBOX_PUBLIC_TOKEN;

const CANDIDATE = {
  candidateId: "00000000-0000-4000-8000-000000000001",
  label: "Candidate",
  pickup: {
    name: "Candidate pickup",
    address: null,
    locationType: null,
    latitude: 37,
    longitude: -88,
    storage: "temporary",
    receipt: "pickup-receipt",
  },
  delivery: {
    name: "Candidate delivery",
    address: null,
    locationType: null,
    latitude: 38,
    longitude: -87,
    storage: "temporary",
    receipt: "delivery-receipt",
  },
  vehicleCount: 1,
  provisionalGrossCents: 50_000,
} as const;

function preview(input: {
  bookedGrossCents?: number | null;
  nominalCapacity?: number | null;
  includeCandidate?: boolean;
  includeBooked?: boolean;
  originLatitude?: number | null;
  fingerprint?: string;
} = {}): TripScenarioPreview {
  const bookedGrossCents = input.bookedGrossCents === undefined
    ? 100_000
    : input.bookedGrossCents;
  const nominalCapacity = input.nominalCapacity === undefined
    ? 2
    : input.nominalCapacity;
  const candidates = input.includeCandidate === false ? [] : [CANDIDATE];
  const bookedSource = {
    id: "load-1",
    loadNumber: "L-100",
    origin: "Booked pickup",
    originAddress: null,
    originType: null,
    originLat: input.originLatitude === undefined ? 35 : input.originLatitude,
    originLng: -90,
    destination: "Booked delivery",
    destinationAddress: null,
    destinationType: null,
    destLat: 36,
    destLng: -89,
    vehicleIds: ["vehicle-1"],
    grossCents: bookedGrossCents,
  };
  const bookedSources = input.includeBooked === false ? [] : [bookedSource];
  const built = buildTripScenarioPlan({
    bookedLoads: bookedSources,
    candidates,
    nominalVehicleCapacity: nominalCapacity,
    driverPayEnabled: true,
    policy: { id: "policy-mile", basis: "PerMile", perMileCents: 70 },
  });
  const bookedCapacity = bookedSources.length === 0
    ? analyzeTripCapacity([], [], nominalCapacity)
    : buildTripScenarioPlan({
        bookedLoads: bookedSources,
        candidates: [],
        nominalVehicleCapacity: nominalCapacity,
        driverPayEnabled: true,
        policy: { id: "policy-mile", basis: "PerMile", perMileCents: 70 },
      }).plan.capacity;
  return {
    scenarioFingerprint: input.fingerprint ?? "a".repeat(64),
    bookedCommitFingerprint: "b".repeat(64),
    bookedCommit: {
      capacity: bookedCapacity,
      resourceConflicts: [],
    },
    generatedAt: "2026-08-23T12:00:00.000Z",
    map: {
      publicToken: "pk.browser",
      styleUrl: "mapbox://styles/mapbox/streets-v12",
    },
    driver: {
      id: "driver-1",
      name: "Dana Driver",
      status: "Active",
      availabilityStatus: "Available",
    },
    pickupDate: "2026-08-24",
    resources: {
      truckId: null,
      trailerId: "trailer-1",
      nominalVehicleCapacity: nominalCapacity,
    },
    bookedLoads: input.includeBooked === false ? [] : [{
      id: "load-1",
      loadNumber: "L-100",
      customerName: "Acme Auto",
      origin: "Booked pickup",
      destination: "Booked delivery",
      activeVehicleCount: 1,
      grossCents: bookedGrossCents,
      billingHref: "/billing?load=load-1",
    }],
    candidates,
    sourceRevisions: {
      driver: { id: "driver-1", updatedAt: "2026-08-23T10:00:00.000Z" },
      truck: null,
      trailer: {
        id: "trailer-1",
        updatedAt: "2026-08-23T10:00:00.000Z",
      },
      loads: [],
    },
    plan: built.plan,
    economics: built.economics,
    resourceConflicts: [],
    persistence: {
      bookedLoadIds: input.includeBooked === false ? [] : ["load-1"],
      candidatesAreEphemeral: true,
    },
  };
}

function source(
  value = preview(),
  policy: TripCompensationPolicyInput | null = {
    id: "policy-mile",
    basis: "PerMile",
    perMileCents: 70,
  }
): TripScenarioRouteSource {
  return { preview: value, driverPayEnabled: true, policy };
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
            coordinates: [[-90 + index, 35 + index], [-89 + index, 36 + index]],
          },
        }],
      })),
    }],
  };
}

function routingFetcher() {
  return vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    const pointCount = (path.split("/").at(-1)?.split(";").length) ?? 0;
    return Response.json(mapboxResponse(pointCount));
  });
}

beforeEach(() => {
  process.env.MAPBOX_TOKEN = "sk.server";
  process.env.MAPBOX_PUBLIC_TOKEN = "pk.browser";
});

afterEach(() => {
  if (originalMapboxToken == null) delete process.env.MAPBOX_TOKEN;
  else process.env.MAPBOX_TOKEN = originalMapboxToken;
  if (originalPublicToken == null) delete process.env.MAPBOX_PUBLIC_TOKEN;
  else process.env.MAPBOX_PUBLIC_TOKEN = originalPublicToken;
});

describe("paid Trip scenario routing", () => {
  it("calculates exact route economics and booked-only deltas", async () => {
    const fetcher = routingFetcher();
    const result = await calculateTripScenarioRoute(
      source(),
      fetcher,
      undefined,
      new Date("2026-08-23T12:05:00.000Z")
    );

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      scenarioFingerprint: "a".repeat(64),
      generatedAt: "2026-08-23T12:05:00.000Z",
      scenario: {
        status: "ready",
        metrics: { totalMiles: 300, totalDurationSeconds: 18_000 },
        economics: {
          grossCents: 150_000,
          projectedDriverPayCents: 21_000,
          projectedContributionCents: 129_000,
          grossPerMileCents: 500,
          contributionPerMileCents: 430,
          payStatus: "ready",
        },
      },
      baseline: {
        status: "ready",
        metrics: { totalMiles: 100, totalDurationSeconds: 6_000 },
        economics: {
          grossCents: 100_000,
          projectedDriverPayCents: 7_000,
          projectedContributionCents: 93_000,
          grossPerMileCents: 1_000,
          contributionPerMileCents: 930,
        },
      },
      baselineReason: null,
      delta: {
        totalDistanceMeters: 321_868,
        totalDurationSeconds: 12_000,
        grossCents: 50_000,
        projectedDriverPayCents: 14_000,
        projectedContributionCents: 36_000,
        grossPerMileCents: -500,
        contributionPerMileCents: -500,
      },
    });
  });

  it("routes candidate-only freight without inventing a booked baseline", async () => {
    const fetcher = routingFetcher();
    const scenarioSource = source(preview({ includeBooked: false }));

    expect(tripScenarioRouteProviderRequestCost(scenarioSource)).toBe(1);
    const result = await calculateTripScenarioRoute(scenarioSource, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      scenario: {
        status: "ready",
        economics: { grossCents: 50_000 },
      },
      baseline: null,
      baselineReason: "no_booked_loads",
      delta: null,
    });
  });

  it("returns typed nulls and consumes no provider call for missing coordinates", async () => {
    const fetcher = routingFetcher();
    const value = preview({ originLatitude: null, nominalCapacity: null });
    const scenarioSource = source(value);

    expect(tripScenarioRouteProviderRequestCost(scenarioSource)).toBe(0);
    const result = await calculateTripScenarioRoute(scenarioSource, fetcher);

    expect(fetcher).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      scenario: {
        status: "incomplete",
        reason: "coordinates_missing",
        metrics: null,
        missingPoints: [{ reason: "coordinates_missing" }],
        capacity: {
          analysis: { nominalCapacity: null, capacityStatus: "skipped" },
          utilizationUnavailableReason: "nominal_capacity_missing",
        },
        economics: {
          grossPerMileCents: null,
          grossPerMileUnavailableReason: "route_incomplete",
          projectedDriverPayCents: null,
          payStatus: "route_miles_required",
        },
      },
      baseline: null,
      baselineReason: "scenario_route_incomplete",
      delta: null,
    });
  });

  it("never substitutes zero for unconfirmed canonical money", async () => {
    const result = await calculateTripScenarioRoute(
      source(preview({ bookedGrossCents: null, includeCandidate: false })),
      routingFetcher()
    );

    expect(result.scenario).toMatchObject({
      status: "ready",
      economics: {
        grossCents: null,
        projectedDriverPayCents: null,
        projectedContributionCents: null,
        grossPerMileCents: null,
        contributionPerMileCents: null,
        payStatus: "gross_incomplete",
        grossPerMileUnavailableReason: "gross_incomplete",
        contributionPerMileUnavailableReason: "gross_incomplete",
      },
    });
  });

  it("prices every Directions chunk and the booked baseline before spend", () => {
    const value = preview({ includeCandidate: false });
    value.plan.stops = Array.from({ length: 26 }, (_, index) => ({
      ...value.plan.stops[index % value.plan.stops.length],
      key: `stop-${index + 1}`,
      sequence: index + 1,
      latitude: 30 + index / 100,
      longitude: -90 + index / 100,
    }));
    value.plan.movements = Array.from({ length: 13 }, (_, index) => ({
      source: { kind: "booked" as const, loadId: `load-${index + 1}` },
      vehicleKey: `vehicle-${index + 1}`,
      pickupStopKey: `stop-${index * 2 + 1}`,
      deliveryStopKey: `stop-${index * 2 + 2}`,
      capacityUnits: 1 as const,
    }));
    value.plan.bookedLoadCount = 13;
    value.plan.vehicleCount = 13;

    expect(tripScenarioRouteProviderRequestCost(source(value))).toBe(2);
  });

  it("refuses more than 250 route points before limiter or provider spend", () => {
    const value = preview({ includeCandidate: false });
    value.plan.stops = Array.from({ length: 251 }, (_, index) => ({
      ...value.plan.stops[index % value.plan.stops.length],
      key: `stop-${index + 1}`,
      sequence: index + 1,
      latitude: 30 + index / 1_000,
      longitude: -90 + index / 1_000,
    }));
    value.plan.movements = [
      ...Array.from({ length: 125 }, (_, index) => ({
        source: { kind: "booked" as const, loadId: `load-${index + 1}` },
        vehicleKey: `vehicle-${index + 1}`,
        pickupStopKey: `stop-${index * 2 + 1}`,
        deliveryStopKey: `stop-${index * 2 + 2}`,
        capacityUnits: 1 as const,
      })),
      {
        source: { kind: "booked" as const, loadId: "load-126" },
        vehicleKey: "vehicle-126",
        pickupStopKey: "stop-250",
        deliveryStopKey: "stop-251",
        capacityUnits: 1 as const,
      },
    ];

    expect(() => tripScenarioRouteProviderRequestCost(source(value)))
      .toThrowError(expect.objectContaining({ code: "trip_route_too_large" }));
  });

  it("honors a cancelled request before Mapbox spend", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = routingFetcher();

    await expect(calculateTripScenarioRoute(
      source(preview({ includeCandidate: false })),
      fetcher,
      controller.signal
    )).rejects.toMatchObject({ code: "mapbox_failed" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
