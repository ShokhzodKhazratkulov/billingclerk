import { describe, expect, it } from "vitest";
import { analyzeTripCapacity } from "./capacity";
import {
  finalizeTripOpportunities,
  opportunityExclusions,
  prepareTripOpportunities,
  type PreparedTripOpportunity,
  type TripOpportunityLoadSource,
} from "./opportunity-ranker";
import type {
  RoutableTripRoutePoint,
  RoutedTripLegInput,
} from "./route-plan";

function point(id: string, longitude: number, latitude = 40): RoutableTripRoutePoint {
  return {
    id,
    kind: "stop",
    sequence: 1,
    label: id,
    address: null,
    purpose: null,
    latitude,
    longitude,
    loadIds: [],
  };
}

function load(overrides: Partial<TripOpportunityLoadSource> = {}): TripOpportunityLoadSource {
  return {
    loadId: "load-1",
    loadNumber: "L-1",
    customerName: "Broker",
    origin: "Pickup",
    destination: "Delivery",
    pickupDate: "2026-08-23",
    promisedDeliveryDate: "2026-08-24",
    vehicleCount: 1,
    billingHref: "/billing?load=load-1",
    status: "Pending",
    driverId: null,
    workflowState: null,
    settled: false,
    originAddress: null,
    destinationAddress: null,
    originLatitude: 40,
    originLongitude: -74.8,
    destinationLatitude: 40,
    destinationLongitude: -74.2,
    activeVehicleIds: ["vehicle-1"],
    grossCents: 100_000,
    ...overrides,
  };
}

function legs(
  points: RoutableTripRoutePoint[],
  distances: number[]
): RoutedTripLegInput[] {
  return distances.map((distanceMeters, index) => ({
    from: points[index],
    to: points[index + 1],
    distanceMeters,
    durationSeconds: distanceMeters,
    geometry: [
      [points[index].longitude, points[index].latitude],
      [points[index + 1].longitude, points[index + 1].latitude],
    ],
  }));
}

describe("Trip opportunity eligibility and ranking", () => {
  it("explains every hard eligibility refusal instead of guessing", () => {
    const reasons = opportunityExclusions(load({
      status: "InTransit",
      driverId: "driver-2",
      workflowState: "InTransit",
      settled: true,
      pickupDate: null,
      promisedDeliveryDate: null,
      activeVehicleIds: [],
      originLatitude: null,
    }), "2026-08-23", "2026-08-24");

    expect(reasons.map(({ code }) => code)).toEqual(expect.arrayContaining([
      "load_status_not_available",
      "load_directly_dispatched",
      "load_workflow_started",
      "load_already_settled",
      "pickup_appointment_missing",
      "delivery_appointment_missing",
      "vehicle_identity_missing",
      "coordinates_missing",
    ]));
  });

  it("prefilters with distance while enforcing exact vehicle capacity", () => {
    const routePoints = [point("a", -75), point("b", -74)];
    const capacity = analyzeTripCapacity(
      routePoints.map((entry, index) => ({ id: entry.id, sequence: index + 1 })),
      [],
      1
    );
    const result = prepareTripOpportunities({
      tripId: "trip-1",
      tripStartDay: "2026-08-23",
      tripEndDay: "2026-08-24",
      points: routePoints,
      capacity,
      movements: [],
      nominalCapacity: 1,
      loads: [
        load(),
        load({
          loadId: "load-too-large",
          billingHref: "/billing?load=load-too-large",
          vehicleCount: 2,
          activeVehicleIds: ["vehicle-2", "vehicle-3"],
        }),
      ],
      maxRoutePoints: 250,
    });

    expect(result.prepared).toHaveLength(1);
    expect(result.prepared[0].load.loadId).toBe("load-1");
    expect(result.excluded).toEqual([
      expect.objectContaining({
        loadId: "load-too-large",
        billingHref: "/billing?load=load-too-large",
        reasons: [expect.objectContaining({ code: "capacity_exceeded" })],
      }),
    ]);
  });

  it("uses exact road deltas for ranking and keeps unknown money null", () => {
    const baselinePoints = [point("a", -75), point("b", -74)];
    const baselineCapacity = analyzeTripCapacity(
      baselinePoints.map((entry, index) => ({ id: entry.id, sequence: index + 1 })),
      [],
      2
    );
    function prepared(id: string, grossCents: number | null): PreparedTripOpportunity {
      const source = load({
        loadId: id,
        billingHref: `/billing?load=${id}`,
        activeVehicleIds: [`vehicle-${id}`],
        grossCents,
      });
      const points = [
        baselinePoints[0],
        point(`${id}-pickup`, -74.8),
        point(`${id}-delivery`, -74.2),
        baselinePoints[1],
      ];
      return {
        load: source,
        points,
        capacity: analyzeTripCapacity(
          points.map((entry, index) => ({ id: entry.id, sequence: index + 1 })),
          [{
            id: `movement-${id}`,
            vehicleId: source.activeVehicleIds[0],
            pickupStopId: `${id}-pickup`,
            deliveryStopId: `${id}-delivery`,
            capacityUnits: 1,
            removedAt: null,
          }],
          2
        ),
        pickupInsertIndex: 1,
        deliveryInsertIndex: 2,
        heuristicIncrementalMeters: 1,
      };
    }
    const known = prepared("known", 100_000);
    const unknownGross = prepared("unknown", null);
    const exact = finalizeTripOpportunities({
      baselineCapacity,
      baselineLegs: legs(baselinePoints, [10_000]),
      candidates: [
        { prepared: known, legs: legs(known.points, [3_000, 5_000, 3_000]) },
        { prepared: unknownGross, legs: legs(unknownGross.points, [3_000, 5_000, 4_000]) },
      ],
      economics: {
        driverPayEnabled: false,
        policy: null,
        tripGrossCents: 200_000,
        tripLoadCount: 1,
        tripVehicleCount: 0,
        tripStopCount: 2,
      },
    });

    expect(exact.opportunities[0]).toMatchObject({
      loadId: "known",
      rank: 1,
      metrics: {
        incrementalDistanceMeters: 1_000,
        confirmedGrossCents: { value: 100_000 },
      },
    });
    const missing = exact.opportunities.find(({ loadId }) => loadId === "unknown");
    expect(missing?.metrics.confirmedGrossCents).toEqual({
      value: null,
      coverage: { state: "unknown", reason: "confirmed_gross_missing" },
    });
    expect(missing?.metrics.grossPerIncrementalMileCents.value).toBeNull();
    expect(missing).not.toHaveProperty("driverId");
  });
});
