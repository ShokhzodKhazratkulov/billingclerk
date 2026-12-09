import { describe, expect, it } from "vitest";
import { MoneyError } from "../money";
import { analyzeTripCapacity } from "./capacity";
import {
  METERS_PER_MILE,
  analyzeRoutedTrip,
  moneyPerMileCents,
  routeEconomicsProjection,
  type RoutedTripLegInput,
  type RoutableTripRoutePoint,
} from "./route-plan";

const point = (
  id: string,
  kind: RoutableTripRoutePoint["kind"],
  sequence: number
): RoutableTripRoutePoint => ({
  id,
  kind,
  sequence,
  label: id,
  address: `${id} address`,
  purpose: kind === "stop" ? "Pickup" : "Yard",
  latitude: 40 + sequence,
  longitude: -80 - sequence,
  loadIds: kind === "stop" ? ["load-1"] : [],
});

const routeLeg = (
  from: RoutableTripRoutePoint,
  to: RoutableTripRoutePoint,
  miles: number
): RoutedTripLegInput => ({
  from,
  to,
  distanceMeters: Math.round(miles * METERS_PER_MILE),
  durationSeconds: miles * 60,
  geometry: [[from.longitude, from.latitude], [to.longitude, to.latitude]],
});

describe("Trip route analysis", () => {
  it("joins road legs to the manifest and measures every empty mile", () => {
    const start = point("start", "start-anchor", 0);
    const pickup = point("pickup", "stop", 1);
    const delivery = point("delivery", "stop", 2);
    const end = point("end", "end-anchor", 3);
    const capacity = analyzeTripCapacity(
      [
        { id: pickup.id, sequence: 1 },
        { id: delivery.id, sequence: 2 },
      ],
      [{
        id: "move-1",
        vehicleId: "vehicle-1",
        pickupStopId: pickup.id,
        deliveryStopId: delivery.id,
        capacityUnits: 1,
      }],
      2
    );

    const result = analyzeRoutedTrip([
      routeLeg(start, pickup, 100),
      routeLeg(pickup, delivery, 100),
      routeLeg(delivery, end, 100),
    ], capacity);
    const hundredMileLegMeters = Math.round(100 * METERS_PER_MILE);

    expect(result.legs.map((leg) => leg.loadState)).toEqual([
      "empty",
      "loaded",
      "empty",
    ]);
    expect(result.legs.map((leg) => leg.onboardUnits)).toEqual([0, 1, 0]);
    expect(result.metrics).toMatchObject({
      totalMiles: 300,
      deadheadDistanceMeters: hundredMileLegMeters * 2,
      loadedDistanceMeters: hundredMileLegMeters,
      capacityUtilizationBps: 1_667,
      nominalCapacity: 2,
    });
    expect(result.metrics.emptySlotMeterUnits).toBe(
      hundredMileLegMeters * 5
    );
  });

  it("fails capacity-dependent metrics closed when the movement plan is invalid", () => {
    const pickup = point("pickup", "stop", 1);
    const delivery = point("delivery", "stop", 2);
    const capacity = analyzeTripCapacity(
      [
        { id: pickup.id, sequence: 1 },
        { id: delivery.id, sequence: 2 },
      ],
      [{
        id: "move-1",
        vehicleId: "vehicle-1",
        pickupStopId: delivery.id,
        deliveryStopId: pickup.id,
        capacityUnits: 1,
      }],
      2
    );
    const result = analyzeRoutedTrip([routeLeg(pickup, delivery, 25)], capacity);

    expect(result.legs[0].loadState).toBe("unknown");
    expect(result.metrics.deadheadDistanceMeters).toBeNull();
    expect(result.metrics.loadedDistanceMeters).toBeNull();
    expect(result.metrics.capacityUtilizationBps).toBeNull();
  });

  it("keeps gross and loss-making contribution rates in integer cents", () => {
    const distanceMeters = Math.round(300 * METERS_PER_MILE);
    expect(routeEconomicsProjection({
      grossCents: 150_000,
      projectedDriverPayCents: 250_000,
      projectedContributionCents: -100_000,
      payBasis: "FlatPerTrip",
      unavailableReason: null,
      totalDistanceMeters: distanceMeters,
    })).toMatchObject({
      grossPerMileCents: 500,
      contributionPerMileCents: -333,
    });
  });

  it("rejects float cents and invalid distance instead of coercing them", () => {
    expect(() => moneyPerMileCents(1.5, 100)).toThrow(MoneyError);
    expect(() => moneyPerMileCents(100, -1)).toThrow(RangeError);
    expect(() => moneyPerMileCents(null, 1.5)).toThrow(RangeError);
    expect(moneyPerMileCents(100, 0)).toBeNull();
  });
});
