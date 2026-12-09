import { describe, expect, it } from "vitest";
import { evaluateTripReadiness } from "./readiness";
import type { TripReadinessInput } from "./types";

function readyInput(): TripReadinessInput {
  return {
    activeLoadIds: ["load-1"],
    activePlanningCandidateIds: [],
    activeVehicleIds: ["vehicle-1"],
    stops: [{ id: "pickup", sequence: 1 }, { id: "delivery", sequence: 2 }],
    movements: [
      {
        id: "movement-1",
        vehicleId: "vehicle-1",
        pickupStopId: "pickup",
        deliveryStopId: "delivery",
        capacityUnits: 1,
      },
    ],
    driver: { id: "driver-1", active: true },
    truck: { id: "truck-1", active: true },
    trailer: { id: "trailer-1", active: true, nominalVehicleCapacity: null },
    capacityOverrideRoles: ["owner", "admin"],
    requirePtiForRelease: false,
    settledLoadIds: [],
    otherActiveTripLoadIds: [],
    startedDirectWorkflowLoadIds: [],
    pti: { state: "not-recorded" },
  };
}

/** Two cars, one trailer slot: capacity is the only blocker. */
function overCapacityInput(): TripReadinessInput {
  const input = readyInput();
  input.trailer.nominalVehicleCapacity = 1;
  input.activeVehicleIds.push("vehicle-2");
  input.movements.push({
    id: "movement-2",
    vehicleId: "vehicle-2",
    pickupStopId: "pickup",
    deliveryStopId: "delivery",
    capacityUnits: 1,
  });
  return input;
}

function outcome(input: TripReadinessInput, code: string): string | undefined {
  return evaluateTripReadiness(input).checks.find((entry) => entry.code === code)?.outcome;
}

describe("evaluateTripReadiness", () => {
  it("passes a valid plan while explicitly skipping absent capacity and PTI", () => {
    const result = evaluateTripReadiness(readyInput());
    expect(result.ready).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.checks.find((entry) => entry.code === "capacity")?.outcome).toBe("skipped");
    expect(result.checks.find((entry) => entry.code === "pti")?.outcome).toBe("skipped");
  });

  it("blocks Ready while durable speculative candidates remain attached", () => {
    const input = readyInput();
    input.activePlanningCandidateIds = ["candidate-1"];
    const result = evaluateTripReadiness(input);
    expect(result.ready).toBe(false);
    expect(result.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "planning_candidates",
        entityIds: ["candidate-1"],
      }),
    ]));
  });

  it("blocks an empty trip, incomplete movements and inactive resources", () => {
    const input = readyInput();
    input.activeLoadIds = [];
    input.activeVehicleIds.push("vehicle-without-movement");
    input.truck.active = false;
    const result = evaluateTripReadiness(input);
    expect(result.ready).toBe(false);
    expect(result.blockers.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["loads", "movement_stops", "resources"])
    );
  });

  it("blocks both forms of settled money and a started Direct workflow", () => {
    const input = readyInput();
    input.settledLoadIds = ["stamp", "earning-line"];
    input.startedDirectWorkflowLoadIds = ["load-1"];
    input.otherActiveTripLoadIds = ["load-2"];
    const result = evaluateTripReadiness(input);
    expect(result.blockers.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["settlement", "direct_workflow", "trip_ownership"])
    );
  });

  it("skips no PTI, passes a clear PTI, and blocks an out-of-service defect", () => {
    const missing = readyInput();
    expect(outcome(missing, "pti")).toBe("skipped");
    const clear = readyInput();
    clear.pti = { state: "clear" };
    expect(outcome(clear, "pti")).toBe("pass");
    const blocked = readyInput();
    blocked.pti = { state: "blocked", defectIds: ["defect-1"] };
    expect(outcome(blocked, "pti")).toBe("blocked");
  });

  it("blocks a missing PTI when the org enables the release requirement", () => {
    const input = readyInput();
    input.requirePtiForRelease = true;
    expect(outcome(input, "pti")).toBe("blocked");
  });

  it("enforces capacity override role and nonblank reason server-side", () => {
    const base = readyInput();
    base.trailer.nominalVehicleCapacity = 1;
    base.activeVehicleIds.push("vehicle-2");
    base.movements.push({
      id: "movement-2",
      vehicleId: "vehicle-2",
      pickupStopId: "pickup",
      deliveryStopId: "delivery",
      capacityUnits: 1,
    });

    const dispatcher = structuredClone(base);
    dispatcher.capacityOverride = { actorRole: "dispatcher", reason: "short route" };
    expect(outcome(dispatcher, "capacity")).toBe("blocked");

    const blank = structuredClone(base);
    blank.capacityOverride = { actorRole: "owner", reason: "   " };
    expect(outcome(blank, "capacity")).toBe("blocked");

    const approved = structuredClone(base);
    approved.capacityOverride = { actorRole: "admin", reason: "Reviewed deck plan" };
    const result = evaluateTripReadiness(approved);
    expect(outcome(approved, "capacity")).toBe("overridden");
    expect(result.ready).toBe(true);

    const noConfiguredRoles = structuredClone(base);
    noConfiguredRoles.capacityOverrideRoles = [];
    noConfiguredRoles.capacityOverride = { actorRole: "owner", reason: "No policy grants this" };
    expect(outcome(noConfiguredRoles, "capacity")).toBe("blocked");
  });

  it("blames the plan change, not the approver's role, for a retired override", () => {
    const base = overCapacityInput();
    const retired = structuredClone(base);
    retired.capacityOverride = { actorRole: "owner", reason: "Owner measured the deck" };
    retired.capacityOverrideRetired = "plan_changed";
    const result = evaluateTripReadiness(retired);
    expect(result.capacityOverride).toBe("plan_changed");
    const capacity = result.checks.find((entry) => entry.code === "capacity");
    expect(capacity?.outcome).toBe("blocked");
    expect(capacity?.message).toContain("retired when the Trip plan changed");
    // The owner IS permitted here; saying otherwise is the false message.
    expect(capacity?.message).not.toContain("not allowed");
  });

  it("names the approving role when the right was narrowed or was never held", () => {
    const base = overCapacityInput();
    for (const actorRole of ["dispatcher", "driver", "not-a-role"]) {
      const input = structuredClone(base);
      input.capacityOverride = { actorRole, reason: "Approved earlier" };
      const result = evaluateTripReadiness(input);
      expect(result.capacityOverride).toBe("role_not_permitted");
      expect(result.checks.find((entry) => entry.code === "capacity")?.message)
        .toContain(`the ${actorRole} role that approved this override`);
    }
  });

  it("separates a missing reason from a missing right, and pins the clean cases", () => {
    const base = overCapacityInput();
    const noReason = structuredClone(base);
    noReason.capacityOverride = { actorRole: "owner", reason: "   " };
    expect(evaluateTripReadiness(noReason).capacityOverride).toBe("reason_missing");

    const noOverride = structuredClone(base);
    expect(evaluateTripReadiness(noOverride).capacityOverride).toBe("none");
    expect(evaluateTripReadiness(noOverride).checks.find((e) => e.code === "capacity")?.message)
      .not.toContain("your role");

    const applied = structuredClone(base);
    applied.capacityOverride = { actorRole: "admin", reason: "Reviewed deck plan" };
    expect(evaluateTripReadiness(applied).capacityOverride).toBe("applied");
    expect(evaluateTripReadiness(readyInput()).capacityOverride).toBe("none");
  });
});
