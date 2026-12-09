import { describe, expect, it } from "vitest";
import { workflowReassignmentDecision } from "./assignment-contract";

describe("workflowReassignmentDecision", () => {
  it("allows a fresh assignment before a workflow exists", () => {
    expect(
      workflowReassignmentDecision({
        currentDriverId: null,
        nextDriverId: "driver-1",
        workflowState: null,
      })
    ).toEqual({ allowed: true, reconcileAssignedWorkflow: false });
  });

  it("reconciles an untouched Assigned workflow to the new driver", () => {
    expect(
      workflowReassignmentDecision({
        currentDriverId: "driver-1",
        nextDriverId: "driver-2",
        workflowState: "Assigned",
      })
    ).toEqual({ allowed: true, reconcileAssignedWorkflow: true });
  });

  it.each(["Acknowledged", "PickupArrived", "InTransit", "Completed"])(
    "blocks rewriting driver evidence after %s",
    (workflowState) => {
      const result = workflowReassignmentDecision({
        currentDriverId: "driver-1",
        nextDriverId: "driver-2",
        workflowState,
      });
      expect(result.allowed).toBe(false);
    }
  );

  it("does not reconcile a no-op save", () => {
    expect(
      workflowReassignmentDecision({
        currentDriverId: "driver-1",
        nextDriverId: "driver-1",
        workflowState: "InTransit",
      })
    ).toEqual({ allowed: true, reconcileAssignedWorkflow: false });
  });
});
