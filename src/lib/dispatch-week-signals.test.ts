import { describe, expect, it } from "vitest";
import {
  canChangeWeekCardStatus,
  canCreateDispatchLoad,
  canDeleteDispatchLoad,
  canManageDispatchDelay,
  canUpdateDispatchLoad,
  dispatchReassignmentBlockReason,
  weekCardSignals,
} from "./dispatch-week-signals";

const today = new Date("2026-07-15T18:00:00Z");
const signal = (status: string, pickupDate: string | null, driverId: string | null = "driver-1") =>
  weekCardSignals({ status, pickupDate, driverId }, today);

describe("week-board card signals", () => {
  it("marks a past-day undelivered load overdue, including an icon-driving boolean", () => {
    expect(signal("Pending", "2026-07-14T23:59:59Z").overdue).toBe(true);
    expect(signal("InTransit", "2026-07-14T00:00:00Z").overdue).toBe(true);
  });

  it("does not mark delivered, same-day, future, or invalid pickups overdue", () => {
    expect(signal("Delivered", "2026-07-14T00:00:00Z").overdue).toBe(false);
    expect(signal("Pending", "2026-07-15T00:00:00Z").overdue).toBe(false);
    expect(signal("Pending", "2026-07-16T00:00:00Z").overdue).toBe(false);
    expect(signal("Pending", "garbage").overdue).toBe(false);
  });

  it("flags unassigned independently of overdue status", () => {
    expect(signal("Pending", "2026-07-16T00:00:00Z", null)).toEqual({ overdue: false, unassigned: true });
  });

  it("mirrors the governed load-update role gate", () => {
    for (const role of ["owner", "admin", "dispatcher", "accountant"])
      expect(canUpdateDispatchLoad(role)).toBe(true);
    for (const role of ["driver", "readonly", undefined])
      expect(canUpdateDispatchLoad(role)).toBe(false);
    expect(canChangeWeekCardStatus).toBe(canUpdateDispatchLoad);
  });

  it("mirrors the narrower governed load-create role gate", () => {
    for (const role of ["owner", "admin", "dispatcher"])
      expect(canCreateDispatchLoad(role)).toBe(true);
    for (const role of ["accountant", "driver", "readonly", undefined])
      expect(canCreateDispatchLoad(role)).toBe(false);
  });

  it("mirrors the governed load-delete role gate", () => {
    for (const role of ["owner", "admin"])
      expect(canDeleteDispatchLoad(role)).toBe(true);
    for (const role of ["dispatcher", "accountant", "driver", "readonly", undefined])
      expect(canDeleteDispatchLoad(role)).toBe(false);
  });

  it("mirrors the narrower web delay-control role gate", () => {
    for (const role of ["owner", "admin", "dispatcher"])
      expect(canManageDispatchDelay(role)).toBe(true);
    for (const role of ["accountant", "driver", "readonly", undefined])
      expect(canManageDispatchDelay(role)).toBe(false);
  });

  it("explains a started-workflow reassignment before an optimistic move", () => {
    expect(dispatchReassignmentBlockReason({
      id: "load-1",
      driverId: "driver-1",
      driverWorkflow: { state: "InTransit" },
      order: null,
    }, "driver-2")).toMatch(/already started/i);
    expect(dispatchReassignmentBlockReason({
      id: "load-1",
      driverId: "driver-1",
      driverWorkflow: { state: "Assigned" },
      order: null,
    }, "driver-2")).toBeNull();
  });

  it("explains shared-order locks while allowing same-driver moves", () => {
    const load = {
      id: "load-1",
      driverId: "driver-1",
      order: {
        _count: { loads: 2 },
        vehicles: [{ assignedLoadId: "load-1" }],
      },
    };
    expect(dispatchReassignmentBlockReason(load, "driver-2")).toMatch(/shares an order/i);
    expect(dispatchReassignmentBlockReason(load, "driver-1")).toBeNull();
  });

  it("detects a shared order from canonical vehicle assignments when count is absent", () => {
    expect(dispatchReassignmentBlockReason({
      id: "load-1",
      driverId: null,
      order: {
        vehicles: [
          { assignedLoadId: "load-1" },
          { assignedLoadId: "load-2" },
        ],
      },
    }, "driver-2")).toMatch(/shares an order/i);
  });

  it("explains finalized and defensive Draft-line settlement locks", () => {
    const base = { id: "load-1", driverId: "driver-1", order: null };
    expect(dispatchReassignmentBlockReason({
      ...base,
      settledOnSettlementId: "settlement-1",
    }, "driver-2")).toMatch(/settlement statement/i);
    expect(dispatchReassignmentBlockReason({
      ...base,
      hasSettlementLine: true,
    }, "driver-2")).toMatch(/settlement statement/i);
    expect(dispatchReassignmentBlockReason({
      ...base,
      settledOnSettlementId: "settlement-1",
    }, "driver-1")).toBeNull();
  });
});
