import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrgSession } from "@/lib/require-auth";

const mocks = vi.hoisted(() => ({
  beginTripCommand: vi.fn(),
  storeTripCommand: vi.fn(),
  lockDrivers: vi.fn(),
  lockFleet: vi.fn(),
  resolveAnchor: vi.fn(),
  validateResources: vi.fn(),
  readPlanningTrip: vi.fn(),
  claimVersion: vi.fn(),
  receiptFor: vi.fn(),
  logActionCritical: vi.fn(),
}));

vi.mock("./command-store", async (original) => ({
  ...await original<typeof import("./command-store")>(),
  beginTripCommand: mocks.beginTripCommand,
  storeTripCommand: mocks.storeTripCommand,
}));
vi.mock("@/lib/p6/load-update-guard", () => ({ lockLoadDriverRowsTx: mocks.lockDrivers }));
vi.mock("@/lib/loads/equipment-assignment", () => ({
  lockFleetAssetSelectionsForAssignment: mocks.lockFleet,
}));
vi.mock("./planning-anchor", () => ({ resolvePermanentTripAnchor: mocks.resolveAnchor }));
vi.mock("./resource-validation", () => ({ validateTripResources: mocks.validateResources }));
vi.mock("./write-core", async (original) => ({
  ...await original<typeof import("./write-core")>(),
  readPlanningTrip: mocks.readPlanningTrip,
  claimPlanningTripVersion: mocks.claimVersion,
  receiptFor: mocks.receiptFor,
}));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logActionCritical }));

import { updateTripPlan } from "./plan-update";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
} as OrgSession;
const tx = {
  trip: { findFirst: vi.fn() },
} as unknown as Prisma.TransactionClient;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(tx.trip.findFirst).mockResolvedValue({
    driverId: "driver-1",
    truckId: "truck-1",
    trailerId: "trailer-1",
  } as never);
  mocks.lockDrivers.mockResolvedValue([]);
  mocks.lockFleet.mockResolvedValue(undefined);
  mocks.beginTripCommand.mockResolvedValue({ kind: "fresh", payloadHash: "a".repeat(64) });
  mocks.readPlanningTrip.mockResolvedValue({
    id: "trip-1",
    tripNumber: "TRIP-000001",
    status: "Planning",
    version: 3,
    driverId: "driver-1",
    truckId: "truck-1",
    trailerId: "trailer-1",
    plannedStartAt: null,
    plannedEndAt: null,
  });
  mocks.validateResources.mockResolvedValue(null);
  mocks.resolveAnchor.mockReturnValue({
    ok: true,
    anchor: {
      type: "place",
      name: "Detroit",
      address: "1 Test Way",
      latitude: 42,
      longitude: -83,
    },
  });
  mocks.claimVersion.mockResolvedValue(4);
  mocks.receiptFor.mockReturnValue({
    tripId: "trip-1",
    tripNumber: "TRIP-000001",
    status: "Planning",
    version: 4,
    effect: "plan_updated",
  });
});

describe("updateTripPlan", () => {
  it("locks assigned resources before Trip authority and atomically applies schedule and anchors", async () => {
    const result = await updateTripPlan(tx, actor, "trip-1", {
      requestId: "plan-update",
      expectedVersion: 3,
      name: "Evening loop",
      plannedStartAt: "2026-08-25T20:00:00.000Z",
      plannedEndAt: "2026-08-26T02:00:00.000Z",
      startAnchor: { action: "replace", receipt: "signed-start" },
      endAnchor: { action: "clear" },
    }, new Date("2026-08-24T12:00:00.000Z"));
    expect(result).toMatchObject({ ok: true, receipt: { effect: "plan_updated", version: 4 } });
    expect(mocks.lockDrivers.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.beginTripCommand.mock.invocationCallOrder[0]!);
    expect(mocks.lockFleet.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.beginTripCommand.mock.invocationCallOrder[0]!);
    expect(mocks.claimVersion).toHaveBeenCalledWith(
      tx,
      "org-a",
      "trip-1",
      3,
      expect.objectContaining({
        name: "Evening loop",
        plannedStartAt: new Date("2026-08-25T20:00:00.000Z"),
        startAnchorName: "Detroit",
        endAnchorName: null,
        endAnchorLat: null,
      })
    );
    expect(mocks.storeTripCommand).toHaveBeenCalledWith(tx, expect.objectContaining({
      command: "update_plan",
      expectedVersion: 3,
    }));
    expect(mocks.logActionCritical).toHaveBeenCalledTimes(1);
  });

  it("replays before verifying replace receipts or reading Planning state", async () => {
    const receipt = {
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
      status: "Planning",
      version: 4,
      effect: "plan_updated",
    };
    mocks.beginTripCommand.mockResolvedValue({ kind: "replay", receipt });
    await expect(updateTripPlan(tx, actor, "trip-1", {
      requestId: "plan-update",
      expectedVersion: 3,
      plannedStartAt: null,
      plannedEndAt: null,
      startAnchor: { action: "replace", receipt: "expired" },
      endAnchor: { action: "keep" },
    })).resolves.toEqual({ ok: true, receipt });
    expect(mocks.resolveAnchor).not.toHaveBeenCalled();
    expect(mocks.readPlanningTrip).not.toHaveBeenCalled();
    expect(mocks.claimVersion).not.toHaveBeenCalled();
  });

  it("fails closed when a fresh replace receipt is not permanent", async () => {
    mocks.resolveAnchor.mockReturnValue({
      ok: false,
      failure: {
        ok: false,
        code: "trip_anchor_not_permanent",
        message: "Temporary only",
      },
    });
    await expect(updateTripPlan(tx, actor, "trip-1", {
      requestId: "plan-update-temporary",
      expectedVersion: 3,
      plannedStartAt: null,
      plannedEndAt: null,
      startAnchor: { action: "replace", receipt: "temporary" },
      endAnchor: { action: "keep" },
    })).resolves.toMatchObject({ ok: false, code: "trip_anchor_not_permanent" });
    expect(mocks.claimVersion).not.toHaveBeenCalled();
  });
});
