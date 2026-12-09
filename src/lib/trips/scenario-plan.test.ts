import { describe, expect, it } from "vitest";
import type { TripScenarioCandidateInput } from "./scenario-contract";
import {
  buildTripScenarioPlan,
  TripScenarioPlanError,
  type TripScenarioBookedPlanSource,
} from "./scenario-plan";

const BOOKED: TripScenarioBookedPlanSource = {
  id: "load-1",
  loadNumber: "L-100",
  origin: "Detroit, MI",
  originAddress: "100 River Rd",
  originType: "Auction",
  originLat: 42.3314,
  originLng: -83.0458,
  destination: "Columbus, OH",
  destinationAddress: "200 Broad St",
  destinationType: "Dealer",
  destLat: 39.9612,
  destLng: -82.9988,
  vehicleIds: ["vehicle-1"],
  grossCents: 100_000,
};

const CANDIDATE: TripScenarioCandidateInput = {
  candidateId: "00000000-0000-4000-8000-000000000001",
  label: "Cleveland lead",
  pickup: {
    name: "Cleveland, OH",
    address: "300 Lake Ave",
    locationType: "Auction",
    latitude: 41.4993,
    longitude: -81.6944,
    storage: "temporary",
    receipt: "pickup-receipt",
  },
  delivery: {
    name: "Pittsburgh, PA",
    address: "400 Penn Ave",
    locationType: "Dealer",
    latitude: 40.4406,
    longitude: -79.9959,
    storage: "temporary",
    receipt: "delivery-receipt",
  },
  vehicleCount: 2,
  provisionalGrossCents: 50_000,
};

describe("pure Trip scenario planner", () => {
  it("combines booked and ephemeral freight without turning a candidate into a Load", () => {
    const result = buildTripScenarioPlan({
      bookedLoads: [BOOKED],
      candidates: [CANDIDATE],
      nominalVehicleCapacity: 2,
      driverPayEnabled: true,
      policy: {
        id: "policy-1",
        basis: "PercentGross",
        percentBps: 8_000,
      },
    });

    expect(result.plan).toMatchObject({
      bookedLoadCount: 1,
      candidateCount: 1,
      vehicleCount: 3,
      capacity: { capacityStatus: "exceeded", peakOnboard: 3, finalOnboard: 0 },
    });
    expect(result.plan.stops.map(({ purpose }) => purpose)).toEqual([
      "Pickup",
      "Pickup",
      "Delivery",
      "Delivery",
    ]);
    expect(result.plan.movements.filter(({ source }) => source.kind === "candidate")).toHaveLength(2);
    expect(result.plan.movements.find(({ source }) => source.kind === "candidate")).toMatchObject({
      source: { kind: "candidate", candidateId: CANDIDATE.candidateId },
    });
    expect(result.economics).toMatchObject({
      bookedGrossCents: 100_000,
      speculativeGrossCents: 50_000,
      grossCents: 150_000,
      includesProvisionalMoney: true,
      projectedDriverPayCents: 120_000,
      projectedContributionCents: 30_000,
      payBasis: "PercentGross",
      payStatus: "ready",
    });
  });

  it("merges only an exact same-purpose location and preserves both source refs", () => {
    const samePickup = {
      ...CANDIDATE,
      pickup: {
        ...CANDIDATE.pickup,
        name: BOOKED.origin,
        address: BOOKED.originAddress,
        latitude: BOOKED.originLat,
        longitude: BOOKED.originLng,
      },
    };
    const result = buildTripScenarioPlan({
      bookedLoads: [BOOKED],
      candidates: [samePickup],
      nominalVehicleCapacity: 4,
      driverPayEnabled: false,
      policy: null,
    });
    const pickup = result.plan.stops.find(({ purpose }) => purpose === "Pickup");
    expect(result.plan.stops).toHaveLength(3);
    expect(pickup).toMatchObject({ pickupUnits: 3, onboardAfter: 3 });
    expect(pickup?.sourceRefs).toEqual([
      { kind: "booked", loadId: "load-1" },
      { kind: "candidate", candidateId: CANDIDATE.candidateId },
    ]);
  });

  it("makes incomplete money and mileage-dependent pay explicit instead of inventing zero", () => {
    const missingGross = buildTripScenarioPlan({
      bookedLoads: [{ ...BOOKED, grossCents: null }],
      candidates: [{ ...CANDIDATE, provisionalGrossCents: null }],
      nominalVehicleCapacity: null,
      driverPayEnabled: true,
      policy: { id: "policy-1", basis: "PercentGross", percentBps: 8_000 },
    });
    expect(missingGross.economics).toMatchObject({
      bookedGrossCents: null,
      speculativeGrossCents: null,
      grossCents: null,
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payStatus: "gross_incomplete",
    });
    expect(missingGross.plan.capacity.capacityStatus).toBe("skipped");

    const perMile = buildTripScenarioPlan({
      bookedLoads: [BOOKED],
      candidates: [],
      nominalVehicleCapacity: 8,
      driverPayEnabled: true,
      policy: { id: "policy-mile", basis: "PerMile", perMileCents: 70 },
    });
    expect(perMile.economics).toMatchObject({
      grossCents: 100_000,
      projectedDriverPayCents: null,
      payBasis: "PerMile",
      payStatus: "route_miles_required",
    });
  });

  it("fails closed on corrupt canonical cents", () => {
    expect(() => buildTripScenarioPlan({
      bookedLoads: [{ ...BOOKED, grossCents: -1 }],
      candidates: [],
      nominalVehicleCapacity: 8,
      driverPayEnabled: false,
      policy: null,
    })).toThrowError(TripScenarioPlanError);
  });
});
