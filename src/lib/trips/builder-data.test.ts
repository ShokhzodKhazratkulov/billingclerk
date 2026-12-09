import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  builderCandidate,
  builderCandidateReason,
  readDriverDayBuilderRows,
  type TripBuilderLoadRow,
} from "./builder-data";

function row(overrides: Partial<TripBuilderLoadRow> = {}): TripBuilderLoadRow {
  return {
    id: "load-1",
    loadNumber: "L-1",
    customerName: "Broker",
    origin: "Detroit, MI",
    originAddress: null,
    originType: null,
    originLat: null,
    originLng: null,
    destination: "Chicago, IL",
    destinationAddress: null,
    destinationType: null,
    destLat: null,
    destLng: null,
    status: "Pending",
    vehicleCount: 1,
    boardPosition: null,
    driverId: "driver-1",
    orderId: "order-1",
    settledOnSettlementId: null,
    compensation: null,
    driverWorkflow: null,
    tripLoads: [],
    assignedVehicles: [{ id: "vehicle-1", movements: [] }],
    ...overrides,
  };
}

describe("driver-day builder eligibility", () => {
  it.each([
    [row(), new Set<string>(), "eligible_move_to_trip"],
    [row({ driverId: null }), new Set<string>(), "eligible_move_to_trip"],
    [row({ status: "Delivered" }), new Set<string>(), "cancelled_or_delivered"],
    [row({ status: "InTransit" }), new Set<string>(), "load_not_pending"],
    [row({ tripLoads: [{ id: "membership-1", tripId: "trip-1" }] }), new Set<string>(), "already_in_trip"],
    [row({ assignedVehicles: [{ id: "vehicle-1", movements: [{ id: "movement-1", tripId: "trip-1" }] }] }), new Set<string>(), "already_in_trip"],
    [row({ driverWorkflow: { state: "Acknowledged" } }), new Set<string>(), "workflow_started"],
    [row({ settledOnSettlementId: "settlement-1" }), new Set<string>(), "already_settled"],
    [row(), new Set(["load-1"]), "already_settled"],
    [row({ assignedVehicles: [] }), new Set<string>(), "vehicle_identity_missing"],
    [row({ vehicleCount: 2 }), new Set<string>(), "vehicle_manifest_incomplete"],
    [row({ vehicleCount: 1, assignedVehicles: [
      { id: "vehicle-1", movements: [] },
      { id: "vehicle-2", movements: [] },
    ] }), new Set<string>(), "vehicle_manifest_incomplete"],
  ] as const)("classifies candidate %#", (candidate, settled, code) => {
    expect(builderCandidateReason(candidate, settled)).toBe(code);
  });

  it("admits selected-driver and unassigned booked freight for the exact pickup day", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const tx = {
      load: { findMany },
      settlementLine: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as Prisma.TransactionClient;

    await readDriverDayBuilderRows(tx, "org-1", "driver-1", "2026-08-26");

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId: "org-1",
        OR: [{ driverId: "driver-1" }, { driverId: null }],
        pickupDate: {
          gte: new Date("2026-08-26T00:00:00.000Z"),
          lt: new Date("2026-08-27T00:00:00.000Z"),
        },
      },
    }));
  });

  it("labels unassigned freight without implying planning already changed dispatch", () => {
    expect(builderCandidate(row({ driverId: null }), new Set())).toMatchObject({
      assignmentState: "unassigned",
      eligibility: {
        eligible: true,
        message: "Ready to stage. Haulspan assigns it to this driver only when the Trip is released.",
      },
    });
    expect(builderCandidate(row(), new Set())).toMatchObject({
      assignmentState: "selected_driver",
      eligibility: {
        eligible: true,
        message: "Ready to move from Direct dispatch into this Trip.",
      },
    });
  });
});
