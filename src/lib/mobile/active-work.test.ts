import { describe, expect, it } from "vitest";
import { TRIP_STATUSES } from "@/lib/trips/vocabulary";
import {
  ACTIVE_WORK_TRIP_STATUSES,
  CLOSED_LOAD_STATUSES,
  CLOSED_WORKFLOW_STATES,
  NATIVE_TRIP_WORKSPACE_STATUSES,
  PTI_EQUIPMENT_TRIP_STATUSES,
  isActiveDriverWork,
} from "./active-work";

describe("trip-status sets are derivations of one another", () => {
  it("keeps the native workspace set as ownership minus Completed", () => {
    expect([...NATIVE_TRIP_WORKSPACE_STATUSES]).toEqual(
      ACTIVE_WORK_TRIP_STATUSES.filter((status) => status !== "Completed")
    );
  });

  it("keeps the PTI equipment set as ownership plus Planning, minus Completed", () => {
    expect([...PTI_EQUIPMENT_TRIP_STATUSES]).toEqual([
      "Planning",
      ...ACTIVE_WORK_TRIP_STATUSES.filter((status) => status !== "Completed"),
    ]);
  });

  it("spells only real Trip statuses", () => {
    for (const set of [
      ACTIVE_WORK_TRIP_STATUSES,
      NATIVE_TRIP_WORKSPACE_STATUSES,
      PTI_EQUIPMENT_TRIP_STATUSES,
    ]) {
      for (const status of set) {
        expect(TRIP_STATUSES).toContain(status);
      }
    }
  });

  it("covers every Trip status exactly once as owning or not owning", () => {
    const owning = new Set<string>(ACTIVE_WORK_TRIP_STATUSES);
    const free = TRIP_STATUSES.filter((status) => !owning.has(status));
    // Planning and Cancelled are the only Trip states that leave their loads
    // executable as Direct work. If a new status appears, this fails and the
    // author has to decide which side it belongs on.
    expect(free).toEqual(["Planning", "Cancelled"]);
  });
});

/**
 * The full membership table from the root-cause report, minus the trip axis
 * (which the Prisma `where` owns): status × persisted workflow state.
 *
 * The row that shipped to production is `Delivered` + `DeliveryInspected`.
 */
const TABLE: ReadonlyArray<{
  status: string;
  workflowState: string | null;
  active: boolean;
}> = [
  { status: "Pending", workflowState: null, active: true },
  { status: "Pending", workflowState: "Assigned", active: true },
  { status: "Pending", workflowState: "Acknowledged", active: true },
  { status: "InTransit", workflowState: "InTransit", active: true },
  { status: "InTransit", workflowState: "DeliveryArrived", active: true },
  { status: "Delivered", workflowState: null, active: false },
  { status: "Delivered", workflowState: "Completed", active: false },
  { status: "Delivered", workflowState: "DeliveryInspected", active: false },
  { status: "Delivered", workflowState: "InTransit", active: false },
  { status: "Delivered", workflowState: "Assigned", active: false },
  { status: "Cancelled", workflowState: null, active: false },
  { status: "Cancelled", workflowState: "Cancelled", active: false },
  { status: "Cancelled", workflowState: "InTransit", active: false },
  { status: "Pending", workflowState: "Cancelled", active: false },
  { status: "Pending", workflowState: "Completed", active: false },
];

describe("isActiveDriverWork", () => {
  it.each(TABLE)(
    "status $status with workflow $workflowState → active=$active",
    ({ status, workflowState, active }) => {
      expect(isActiveDriverWork({ status, workflowState })).toBe(active);
    }
  );

  it("treats a missing workflow state as no opinion, not as closed", () => {
    expect(isActiveDriverWork({ status: "Pending" })).toBe(true);
    expect(isActiveDriverWork({ status: "Delivered" })).toBe(false);
  });

  it("lets the coarse Load.status close a stale workflow row, never the reverse", () => {
    for (const workflowState of ["Assigned", "InTransit", "DeliveryInspected"]) {
      expect(isActiveDriverWork({ status: "Delivered", workflowState })).toBe(false);
    }
    for (const status of ["Pending", "InTransit"]) {
      expect(isActiveDriverWork({ status, workflowState: "Completed" })).toBe(false);
    }
  });

  it("names its terminal sets rather than inlining them", () => {
    expect([...CLOSED_LOAD_STATUSES]).toEqual(["Delivered", "Cancelled"]);
    expect([...CLOSED_WORKFLOW_STATES]).toEqual(["Completed", "Cancelled"]);
  });
});
