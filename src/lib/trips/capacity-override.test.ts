import { describe, expect, it } from "vitest";
import {
  capacityPlanDigest,
  pinnedCapacityOverride,
} from "./capacity-override";
import type { TripReadinessInput } from "./types";

function input(patch: Partial<TripReadinessInput> = {}): TripReadinessInput {
  return {
    activeLoadIds: ["load-1"],
    activePlanningCandidateIds: [],
    activeVehicleIds: ["veh-1", "veh-2"],
    stops: [
      { id: "stop-1", sequence: 1, status: "Planned" },
      { id: "stop-2", sequence: 2, status: "Planned" },
    ],
    movements: [
      {
        id: "mv-1",
        vehicleId: "veh-1",
        pickupStopId: "stop-1",
        deliveryStopId: "stop-2",
        capacityUnits: 1,
        status: "Planned",
      },
      {
        id: "mv-2",
        vehicleId: "veh-2",
        pickupStopId: "stop-1",
        deliveryStopId: "stop-2",
        capacityUnits: 1,
        status: "Planned",
      },
    ],
    driver: { id: "driver-1", active: true },
    truck: { id: "truck-1", active: true },
    trailer: { id: "trailer-1", active: true, nominalVehicleCapacity: 1 },
    capacityOverrideRoles: ["dispatcher"],
    requirePtiForRelease: false,
    settledLoadIds: [],
    otherActiveTripLoadIds: [],
    startedDirectWorkflowLoadIds: [],
    pti: { state: "clear" },
    ...patch,
  };
}

describe("capacityPlanDigest", () => {
  it("ignores collection order so a re-read cannot invalidate its own override", () => {
    const reordered = input({
      stops: [...input().stops].reverse(),
      movements: [...input().movements].reverse(),
      activeVehicleIds: ["veh-2", "veh-1"],
      activeLoadIds: ["load-1", "load-1"],
    });
    expect(capacityPlanDigest(reordered)).toBe(capacityPlanDigest(input()));
  });

  it("ignores rules the capacity verdict does not depend on", () => {
    expect(capacityPlanDigest(input({
      pti: { state: "not-recorded" },
      settledLoadIds: ["load-1"],
      capacityOverrideRoles: ["owner"],
      driver: { id: "driver-2", active: false },
    }))).toBe(capacityPlanDigest(input()));
  });

  it("moves when the trailer's capacity denominator changes off the Trip row", () => {
    expect(capacityPlanDigest(input({
      trailer: { id: "trailer-1", active: true, nominalVehicleCapacity: 2 },
    }))).not.toBe(capacityPlanDigest(input()));
  });

  it.each([
    ["a vehicle joins the manifest", { activeVehicleIds: ["veh-1", "veh-2", "veh-3"] }],
    ["a load joins the manifest", { activeLoadIds: ["load-1", "load-2"] }],
    ["a trailer is swapped", {
      trailer: { id: "trailer-9", active: true, nominalVehicleCapacity: 1 },
    }],
    ["a stop is resequenced", {
      stops: [
        { id: "stop-1", sequence: 3, status: "Planned" as const },
        { id: "stop-2", sequence: 2, status: "Planned" as const },
      ],
    }],
    ["a stop is cancelled", {
      stops: [
        { id: "stop-1", sequence: 1, status: "Planned" as const },
        { id: "stop-2", sequence: 2, status: "Cancelled" as const },
      ],
    }],
  ])("moves when %s", (_label, patch) => {
    expect(capacityPlanDigest(input(patch))).not.toBe(capacityPlanDigest(input()));
  });

  it("moves when a movement is retimed, resized, or tombstoned", () => {
    const base = capacityPlanDigest(input());
    const [first, ...rest] = input().movements;
    expect(capacityPlanDigest(input({
      movements: [{ ...first, capacityUnits: 2 }, ...rest],
    }))).not.toBe(base);
    expect(capacityPlanDigest(input({
      movements: [{ ...first, deliveryStopId: "stop-3" }, ...rest],
    }))).not.toBe(base);
    expect(capacityPlanDigest(input({
      movements: [{ ...first, removedAt: new Date("2026-08-25T00:00:00.000Z") }, ...rest],
    }))).not.toBe(base);
  });
});

describe("pinnedCapacityOverride", () => {
  const pinned = {
    capacityOverrideReason: "Owner measured the deck.",
    capacityOverrideRole: "dispatcher",
    capacityOverridePlanDigest: "digest",
  };

  it("reads a complete trio back", () => {
    expect(pinnedCapacityOverride(pinned)).toEqual({
      actorRole: "dispatcher",
      reason: "Owner measured the deck.",
      planDigest: "digest",
    });
  });

  it.each([
    ["reason", { capacityOverrideReason: null }],
    ["role", { capacityOverrideRole: null }],
    ["digest", { capacityOverridePlanDigest: null }],
  ])("fails closed when %s is missing", (_label, patch) => {
    expect(pinnedCapacityOverride({ ...pinned, ...patch })).toBeNull();
  });

  it("returns an ineligible stored role instead of swallowing it", () => {
    // Dropping it here would hand the evaluator NO override, and the refusal
    // would degrade to the generic "the Trip changed after it was marked ready".
    // The evaluator's membership test still fails closed on every one of these.
    for (const role of ["driver", "readonly", "accountant", "not-a-role", ""]) {
      const read = pinnedCapacityOverride({ ...pinned, capacityOverrideRole: role });
      if (role === "") {
        expect(read).toBeNull();
        continue;
      }
      expect(read).toEqual({
        actorRole: role,
        reason: pinned.capacityOverrideReason,
        planDigest: pinned.capacityOverridePlanDigest,
      });
    }
  });
});
