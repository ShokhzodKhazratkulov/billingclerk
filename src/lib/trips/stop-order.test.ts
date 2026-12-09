import { describe, expect, it } from "vitest";
import {
  TRIP_STOP_PARK_OFFSET,
  StopOrderError,
  canMoveTripStop,
  moveStopToIndex,
  planStopReorder,
  tripStopDependencyViolation,
} from "./stop-order";

const current = [
  { id: "a", sequence: 1 },
  { id: "b", sequence: 2 },
  { id: "c", sequence: 3 },
];

describe("planStopReorder", () => {
  it("shares one bounded move intent across drag and keyboard controls", () => {
    expect(moveStopToIndex(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveStopToIndex(["a", "b", "c"], "a", 99)).toEqual(["b", "c", "a"]);
    expect(moveStopToIndex(["a", "b", "c"], "missing", 1)).toEqual(["a", "b", "c"]);
  });

  it("preflights pickup-before-delivery for arrows and drag targets", () => {
    const movements = [{
      id: "movement-1",
      vehicleId: "vehicle-1",
      pickupStopId: "pickup",
      deliveryStopId: "delivery",
      capacityUnits: 1,
    }];

    expect(tripStopDependencyViolation(["pickup", "waypoint", "delivery"], movements)).toBeNull();
    expect(tripStopDependencyViolation(["delivery", "pickup", "waypoint"], movements)).toMatchObject({
      movementId: "movement-1",
      vehicleId: "vehicle-1",
    });
    expect(canMoveTripStop(["pickup", "waypoint", "delivery"], movements, "delivery", 0)).toBe(false);
    expect(canMoveTripStop(["pickup", "waypoint", "delivery"], movements, "waypoint", 0)).toBe(true);
  });
  it("plans the sanctioned park-then-dense-write permutation", () => {
    const plan = planStopReorder(current, ["c", "a", "b"]);
    expect(plan.changed).toBe(true);
    expect(plan.parkOffset).toBe(1_000_000);
    expect(plan.parkWrites).toEqual([
      { stopId: "a", fromSequence: 1, parkedSequence: 1 + TRIP_STOP_PARK_OFFSET },
      { stopId: "b", fromSequence: 2, parkedSequence: 2 + TRIP_STOP_PARK_OFFSET },
      { stopId: "c", fromSequence: 3, parkedSequence: 3 + TRIP_STOP_PARK_OFFSET },
    ]);
    expect(plan.finalWrites).toEqual([
      { stopId: "c", sequence: 1 },
      { stopId: "a", sequence: 2 },
      { stopId: "b", sequence: 3 },
    ]);
  });

  it("returns no writes for a no-op", () => {
    expect(planStopReorder(current, ["a", "b", "c"])).toMatchObject({
      changed: false,
      parkWrites: [],
      finalWrites: [],
    });
  });

  it.each([
    [["a", "a", "c"], "duplicate_requested_id"],
    [["a", "b"], "not_a_permutation"],
    [["a", "b", "other"], "not_a_permutation"],
  ] as const)("refuses a non-permutation %j", (requested, code) => {
    expect(() => planStopReorder(current, requested)).toThrowError(
      expect.objectContaining<Partial<StopOrderError>>({ code })
    );
  });

  it("refuses a sequence that cannot be parked in a PostgreSQL INTEGER", () => {
    expect(() =>
      planStopReorder([{ id: "a", sequence: 2_147_000_000 }], ["a"])
    ).toThrowError(expect.objectContaining<Partial<StopOrderError>>({ code: "park_overflow" }));
  });

  it.each([
    [[{ id: "a", sequence: 1 }, { id: "a", sequence: 2 }], "duplicate_current_id"],
    [[{ id: "a", sequence: 1 }, { id: "b", sequence: 1 }], "duplicate_current_sequence"],
    [[{ id: "a", sequence: 0 }], "invalid_current_sequence"],
  ] as const)("refuses malformed current stop state %#", (malformed, code) => {
    expect(() => planStopReorder(malformed, malformed.map((stop) => stop.id))).toThrowError(
      expect.objectContaining<Partial<StopOrderError>>({ code })
    );
  });
});
