import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  WORKFLOW_ACTION_LABELS,
  DRIVER_WORKFLOW_COMMANDS,
  WORKFLOW_TRANSITIONS,
  initialWorkflowState,
  nextWorkflowCommand,
  transitionWorkflow,
  workflowView,
  type DriverWorkflowState,
} from "./workflow-contract";

describe("driver workflow contract", () => {
  it("permits only the ordered golden path", () => {
    let state: DriverWorkflowState = "Assigned";
    for (const command of DRIVER_WORKFLOW_COMMANDS) {
      const result = transitionWorkflow(state, command);
      expect(result.ok).toBe(true);
      if (result.ok) state = result.state;
    }
    expect(state).toBe("Completed");
    expect(nextWorkflowCommand(state)).toBeNull();
  });

  it("rejects skipped and repeated transitions", () => {
    expect(transitionWorkflow("Assigned", "arrive-pickup")).toEqual({
      ok: false,
      expected: "Acknowledged",
    });
    expect(transitionWorkflow("Acknowledged", "acknowledge")).toEqual({
      ok: false,
      expected: "Assigned",
    });
  });

  it("grandfathers coarse legacy states without inventing timestamps", () => {
    expect(initialWorkflowState({ loadStatus: "Pending" })).toBe("Assigned");
    expect(
      initialWorkflowState({
        loadStatus: "Pending",
        pickupSignedAt: "2026-07-26T12:00:00.000Z",
      })
    ).toBe("PickupInspected");
    expect(initialWorkflowState({ loadStatus: "InTransit" })).toBe("InTransit");
    expect(initialWorkflowState({ loadStatus: "Delivered" })).toBe("Completed");
    expect(initialWorkflowState({ loadStatus: "Cancelled" })).toBe("Cancelled");
  });

  it("builds a stable mobile view from the authority state", () => {
    expect(workflowView("PickupArrived", "vehicle-1")).toEqual({
      state: "PickupArrived",
      nextCommand: "validate-vin",
      nextActionLabel: "Validate VIN",
      completedSteps: 2,
      totalSteps: 8,
      vehicleId: "vehicle-1",
    });
  });
});

describe("composite stop commands", () => {
  /**
   * The legacy surface is a WIRE CONTRACT, not an implementation detail.
   * apps/mobile/src/lib/schemas.ts parses workflow.nextCommand with a z.enum of
   * exactly these eight names, and zod strips what it does not declare — so a
   * composite leaking into this surface would make every installed client fail
   * to parse the entire loads payload, not just this field (C-27, the shape of
   * the bug that shipped in #350).
   */
  it("leaves the eight legacy commands byte-identical", () => {
    expect(DRIVER_WORKFLOW_COMMANDS).toHaveLength(8);
    expect(Object.keys(WORKFLOW_TRANSITIONS)).toHaveLength(8);
    expect(nextWorkflowCommand("VinVerified")).toBe("confirm-pickup-inspection");
    expect(nextWorkflowCommand("PickupInspected")).toBe("start-transit");
    expect(workflowView("Completed", null).totalSteps).toBe(8);
  });

  /**
   * The composite is RETIRED (owner decision 2026-08-16). This is the guard
   * that keeps it retired.
   *
   * `complete-pickup` / `complete-delivery` sat in this contract for weeks
   * with no executor behind them. A name in a shared contract reads as
   * available, so re-adding one costs nothing and breaks everything: the
   * request handler validates with `z.enum(DRIVER_WORKFLOW_COMMANDS)`, a 400
   * classifies in the mobile outbox as `blocked` with `nextAttemptAt: null`,
   * and that is terminal for the life of the install.
   */
  it("declares no command the server cannot execute", () => {
    const declared = JSON.stringify([
      ...DRIVER_WORKFLOW_COMMANDS,
      ...Object.keys(WORKFLOW_TRANSITIONS),
      ...Object.keys(WORKFLOW_ACTION_LABELS),
    ]);
    expect(declared).not.toContain("complete-pickup");
    expect(declared).not.toContain("complete-delivery");
  });

  /**
   * The same rule, read off the SOURCE, because the check above is narrower
   * than its own claim.
   *
   * Proved by falsification: re-adding `complete-pickup` as a NEW exported
   * const leaves the three-collection check fully green, which is exactly how
   * the name would come back — nobody re-adds it to an array called
   * DRIVER_WORKFLOW_COMMANDS, they add a new one beside it. Reading the file
   * catches any declaration, and the tombstone comment explaining the
   * retirement is stripped first so the guard cannot fail on its own
   * explanation.
   */
  it("carries the retired names nowhere but the comment explaining them", () => {
    const source = readFileSync(
      new URL("./workflow-contract.ts", import.meta.url),
      "utf8"
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(source).not.toContain("complete-pickup");
    expect(source).not.toContain("complete-delivery");
  });
});
