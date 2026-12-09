import { describe, expect, it } from "vitest";
import { analyzeTripCapacity } from "./capacity";
import type { TripMovementPlan, TripStopPlan } from "./types";

const stops: TripStopPlan[] = [
  { id: "p1", sequence: 1 },
  { id: "p2", sequence: 2 },
  { id: "d1", sequence: 3 },
  { id: "d2", sequence: 4 },
];

const movement = (
  id: string,
  vehicleId: string,
  pickupStopId: string,
  deliveryStopId: string,
  extra: Partial<TripMovementPlan> = {}
): TripMovementPlan => ({
  id,
  vehicleId,
  pickupStopId,
  deliveryStopId,
  capacityUnits: 1,
  ...extra,
});

describe("analyzeTripCapacity", () => {
  it("computes onboard count after every stop, peak and final zero", () => {
    const result = analyzeTripCapacity(
      stops,
      [movement("m1", "v1", "p1", "d1"), movement("m2", "v2", "p2", "d2")],
      2
    );
    expect(result.timeline.map((point) => point.onboardAfter)).toEqual([1, 2, 1, 0]);
    expect(result.peakOnboard).toBe(2);
    expect(result.finalOnboard).toBe(0);
    expect(result.capacityStatus).toBe("within");
    expect(result.issues).toEqual([]);
  });

  it("skips capacity visibly when it is absent without treating it as zero", () => {
    const result = analyzeTripCapacity(stops, [movement("m1", "v1", "p1", "d1")], null);
    expect(result.capacityStatus).toBe("skipped");
    expect(result.nominalCapacity).toBeNull();
    expect(result.timeline.every((point) => !point.exceedsNominalCapacity)).toBe(true);
  });

  it("reports every after-stop capacity breach", () => {
    const result = analyzeTripCapacity(
      stops,
      [movement("m1", "v1", "p1", "d1"), movement("m2", "v2", "p2", "d2")],
      1
    );
    expect(result.capacityStatus).toBe("exceeded");
    expect(result.issues.filter((entry) => entry.code === "capacity_exceeded")).toHaveLength(1);
    expect(result.timeline[1]).toMatchObject({ onboardAfter: 2, exceedsNominalCapacity: true });
  });

  it("refuses pickup at or after delivery and exposes underflow", () => {
    const result = analyzeTripCapacity(stops, [movement("m1", "v1", "d1", "p1")], 3);
    expect(result.issues.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["pickup_not_before_delivery", "negative_onboard"])
    );
    expect(result.capacityStatus).toBe("invalid");
  });

  it("reports a missing delivery and a non-zero final onboard count", () => {
    const result = analyzeTripCapacity(stops, [movement("m1", "v1", "p1", "absent")], 3);
    expect(result.issues.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["delivery_stop_missing", "nonzero_final_onboard"])
    );
    expect(result.finalOnboard).toBe(1);
  });

  it("uses removedAt as the only tombstone", () => {
    const removed = movement("gone", "v0", "p1", "d1", {
      status: "Planned",
      removedAt: "2026-08-21T00:00:00.000Z",
    });
    const statusOnly = movement("active", "v1", "p1", "d1", { status: "Removed" });
    const result = analyzeTripCapacity(stops, [removed, statusOnly], 1);
    expect(result.activeMovementCount).toBe(1);
    expect(result.peakOnboard).toBe(1);
  });

  it("refuses invalid units and an active movement on a cancelled stop", () => {
    const result = analyzeTripCapacity(
      [{ id: "p", sequence: 1, status: "Cancelled" }, { id: "d", sequence: 2 }],
      [movement("m1", "v1", "p", "d", { capacityUnits: 0 })],
      1
    );
    expect(result.issues.map((entry) => entry.code)).toContain("invalid_capacity_units");

    const activeUnits = analyzeTripCapacity(
      [{ id: "p", sequence: 1, status: "Cancelled" }, { id: "d", sequence: 2 }],
      [movement("m1", "v1", "p", "d")],
      1
    );
    expect(activeUnits.issues.map((entry) => entry.code)).toContain("movement_stop_inactive");
  });

  it("fails closed on duplicate active vehicle movements", () => {
    const result = analyzeTripCapacity(
      stops,
      [movement("m1", "vehicle-1", "p1", "d1"), movement("m2", "vehicle-1", "p2", "d2")],
      2
    );
    expect(result.capacityStatus).toBe("invalid");
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: "duplicate_vehicle_movement", vehicleId: "vehicle-1" })
    );
  });

  it.each([0, -1, 1.5, Number.MAX_VALUE])(
    "fails closed on invalid nominal capacity %s",
    (nominalCapacity) => {
      const result = analyzeTripCapacity(
        stops,
        [movement("m1", "vehicle-1", "p1", "d1")],
        nominalCapacity
      );
      expect(result.capacityStatus).toBe("invalid");
      expect(result.issues.map((entry) => entry.code)).toContain("invalid_nominal_capacity");
    }
  );
});
