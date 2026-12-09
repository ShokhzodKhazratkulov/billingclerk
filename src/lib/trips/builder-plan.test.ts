import { describe, expect, it } from "vitest";
import { analyzeTripCapacity } from "./capacity";
import { planDriverDayTrip, type DriverDayPlanLoad } from "./builder-plan";

const ROUTES = [
  ["10542609807", "Johnsontown, PA", "Cranberry Twp, PA", null, null],
  ["10543261446", "Johnsontown, PA", "Cranberry Twp, PA", null, null],
  ["10543270455", "Pittsburgh, PA", "Cranberry Twp, PA", null, null],
  ["10543272549", "Heidelberg, PA", "Cranberry Twp, PA", null, null],
  ["112796", "Cranberry TWP PA", "Ephrata PA", "16066, Cranberry Township Cranberry Township, PA", "17522, Ephrata East Cocalico Township, PA"],
  ["112796-2", "Cranberry Twp, PA", "Ephrata, PA", null, null],
  ["16123081", "Fairview, PA", "White Oak, PA", null, null],
  ["16190695", "Fairview, PA", "Wexford, PA", null, null],
] as const;

function referenceLoads(): DriverDayPlanLoad[] {
  return ROUTES.map(([loadNumber, origin, destination, originAddress, destinationAddress], index) => ({
    id: `load-${index + 1}`,
    loadNumber,
    boardPosition: null,
    origin,
    originAddress,
    originType: null,
    originLat: null,
    originLng: null,
    destination,
    destinationAddress,
    destinationType: null,
    destLat: null,
    destLng: null,
    vehicles: [{ id: `vehicle-${index + 1}` }],
  }));
}

describe("driver-day trip planner", () => {
  it("reproduces the measured 2026-02-13 run as 8 movements and 11 purpose-scoped stops", () => {
    const plan = planDriverDayTrip(referenceLoads());
    expect(plan.movements).toHaveLength(8);
    expect(plan.stops).toHaveLength(11);
    expect(plan.stops.filter(({ purpose }) => purpose === "Pickup")).toHaveLength(6);
    expect(plan.stops.filter(({ purpose }) => purpose === "Delivery")).toHaveLength(5);

    const stopIds = new Map(plan.stops.map((stop) => [stop.key, `stop-${stop.sequence}`]));
    const capacity = analyzeTripCapacity(
      plan.stops.map((stop) => ({ id: stopIds.get(stop.key)!, sequence: stop.sequence })),
      plan.movements.map((movement, index) => ({
        id: `movement-${index}`,
        vehicleId: movement.vehicleId,
        pickupStopId: stopIds.get(movement.pickupStopKey)!,
        deliveryStopId: stopIds.get(movement.deliveryStopKey)!,
        capacityUnits: movement.capacityUnits,
        removedAt: null,
      })),
      null
    );
    expect(capacity.capacityStatus).toBe("skipped");
    expect(capacity.peakOnboard).toBe(8);
    expect(capacity.finalOnboard).toBe(0);
    expect(capacity.issues).toEqual([]);
  });

  it("reuses only the same exact normalized location within the same purpose", () => {
    const loads = referenceLoads().slice(0, 2);
    loads[1] = { ...loads[1], origin: "  johnsontown,   pa  " };
    const plan = planDriverDayTrip(loads);
    expect(plan.stops).toHaveLength(2);
    expect(plan.stops.map(({ purpose }) => purpose)).toEqual(["Pickup", "Delivery"]);
  });
});
