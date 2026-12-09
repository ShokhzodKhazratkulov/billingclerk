import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ownerLock: vi.fn(),
  beginCommand: vi.fn(),
  lockOrderLoad: vi.fn(),
  readPlanningTrip: vi.fn(),
  readSource: vi.fn(),
  prepare: vi.fn(),
  compensationFailure: vi.fn(),
  settlementFailure: vi.fn(),
  plan: vi.fn(),
  capacity: vi.fn(),
  commit: vi.fn(),
}));

vi.mock("./ownership", () => ({ takeLoadOwnerLock: mocks.ownerLock }));
vi.mock("@/lib/p6/load-update-guard", () => ({ lockOrderThenLoadTx: mocks.lockOrderLoad }));
vi.mock("./command-store", () => ({
  beginTripCommand: mocks.beginCommand,
  idempotencyCollision: () => ({ ok: false, code: "idempotency_collision", message: "collision" }),
}));
vi.mock("./write-core", () => ({
  readPlanningTrip: mocks.readPlanningTrip,
  isTripWriteFailure: (value: { ok?: boolean }) => value.ok === false,
}));
vi.mock("./opportunity-source-server", () => ({
  readTripOpportunitySourceTx: mocks.readSource,
}));
vi.mock("./opportunity-server", () => ({
  prepareTripOpportunityEvaluation: mocks.prepare,
}));
vi.mock("./compensation-guard", () => ({
  tripCompensationMembershipFailure: mocks.compensationFailure,
}));
vi.mock("./settlement-guard", () => ({ settledLoadFailure: mocks.settlementFailure }));
vi.mock("./opportunity-accept-plan", () => {
  class TripOpportunityAcceptancePlanError extends Error {}
  return {
    planOpportunityAcceptance: mocks.plan,
    TripOpportunityAcceptancePlanError,
  };
});
vi.mock("./capacity", () => ({ analyzeTripCapacity: mocks.capacity }));
vi.mock("./membership-write", () => ({ commitTripMembership: mocks.commit }));
vi.mock("./route-plan-server", () => ({
  TripRoutePlanError: class TripRoutePlanError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
    }
  },
}));

import { acceptTripOpportunity } from "./opportunity-accept-server";

const fingerprint = "a".repeat(64);
const input = {
  requestId: "request-1",
  expectedVersion: 7,
  sourceFingerprint: fingerprint,
  loadId: "load-1",
};
const actor = {
  orgId: "org-a",
  userId: "user-1",
  email: "dispatcher@example.test",
  role: "dispatcher",
};
const trip = {
  id: "trip-1",
  tripNumber: "T-1",
  status: "Planning",
  version: 7,
  driverId: "driver-1",
  truckId: "truck-1",
  trailerId: "trailer-1",
  plannedStartAt: new Date(),
  plannedEndAt: new Date(),
};
const prepared = {
  load: { loadId: "load-1", activeVehicleIds: ["vehicle-1"] },
  points: [],
};
const source = {
  tripId: "trip-1",
  tripVersion: 7,
  sourceFingerprint: fingerprint,
  route: { movements: [], nominalCapacity: 2 },
};
const acceptancePlan = {
  finalStopIds: ["stop-1", "pickup", "delivery", "stop-2"],
  newStops: [
    { id: "pickup", sequence: 2, locationType: null, purpose: "Pickup", name: "P", address: null, latitude: 40, longitude: -75 },
    { id: "delivery", sequence: 3, locationType: null, purpose: "Delivery", name: "D", address: null, latitude: 41, longitude: -74 },
  ],
  movements: [{ vehicleId: "vehicle-1", pickupStopId: "pickup", deliveryStopId: "delivery", capacityUnits: 1 }],
};

function tx() {
  return {
    load: {
      findFirst: vi.fn()
        .mockResolvedValueOnce({ id: "load-1", orderId: "order-1" })
        .mockResolvedValueOnce({ settledOnSettlementId: null }),
    },
    tripStop: {
      findMany: vi.fn().mockResolvedValue([
        { id: "stop-1", sequence: 1, status: "Planned" },
        { id: "stop-2", sequence: 2, status: "Planned" },
      ]),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.beginCommand.mockResolvedValue({ kind: "fresh", payloadHash: "payload-hash" });
  mocks.readPlanningTrip.mockResolvedValue(trip);
  mocks.readSource.mockResolvedValue(source);
  mocks.prepare.mockReturnValue({
    source,
    shortlisted: [prepared],
    preparation: { excluded: [], prepared: [prepared] },
  });
  mocks.compensationFailure.mockResolvedValue(null);
  mocks.settlementFailure.mockResolvedValue(null);
  mocks.plan.mockReturnValue(acceptancePlan);
  mocks.capacity.mockReturnValue({ capacityStatus: "within", issues: [] });
  mocks.commit.mockResolvedValue({
    ok: true,
    receipt: { tripId: "trip-1", tripNumber: "T-1", status: "Planning", version: 8, effect: "load_added" },
  });
});

describe("acceptTripOpportunity", () => {
  it("uses the canonical locks and commits the exact prepared insertion once", async () => {
    const client = tx();
    const result = await acceptTripOpportunity(
      client as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    );

    expect(result).toMatchObject({ ok: true, receipt: { version: 8, effect: "load_added" } });
    expect(mocks.ownerLock).toHaveBeenCalledWith(expect.anything(), "org-a", "load-1");
    expect(mocks.beginCommand).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: "add_load",
      payload: {
        expectedVersion: 7,
        sourceFingerprint: fingerprint,
        loadId: "load-1",
      },
    }));
    expect(mocks.ownerLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.beginCommand.mock.invocationCallOrder[0]
    );
    expect(mocks.beginCommand.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.lockOrderLoad.mock.invocationCallOrder[0]
    );
    expect(mocks.lockOrderLoad.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.readSource.mock.invocationCallOrder[0]
    );
    expect(mocks.commit).toHaveBeenCalledWith(expect.anything(), actor, expect.objectContaining({
      finalStopOrderIds: acceptancePlan.finalStopIds,
      newStops: acceptancePlan.newStops,
      movements: acceptancePlan.movements,
      payloadHash: "payload-hash",
    }));
  });

  it("rejects a stale fingerprint before any child write", async () => {
    mocks.readSource.mockResolvedValue({ ...source, sourceFingerprint: "b".repeat(64) });
    const result = await acceptTripOpportunity(
      tx() as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    );

    expect(result).toMatchObject({ ok: false, code: "opportunity_stale", currentVersion: 7 });
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it("rejects an excluded or forged load even with a matching fingerprint", async () => {
    mocks.prepare.mockReturnValue({
      source,
      shortlisted: [],
      preparation: {
        prepared: [],
        excluded: [{
          loadId: "load-1",
          reasons: [{ code: "vehicle_manifest_mismatch", message: "Manifest changed" }],
        }],
      },
    });
    const result = await acceptTripOpportunity(
      tx() as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    );

    expect(result).toMatchObject({
      ok: false,
      code: "opportunity_not_eligible",
      details: { reasons: [{ code: "vehicle_manifest_mismatch" }] },
    });
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it("does not disclose or accept a cross-org load", async () => {
    const client = tx();
    client.load.findFirst.mockReset().mockResolvedValue(null);
    const result = await acceptTripOpportunity(
      client as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    );

    expect(result).toMatchObject({ ok: false, code: "load_not_found" });
    expect(mocks.lockOrderLoad).not.toHaveBeenCalled();
    expect(mocks.readSource).not.toHaveBeenCalled();
  });

  it("replays before source reads and collides on a reused request intent", async () => {
    const receipt = { tripId: "trip-1", tripNumber: "T-1", status: "Planning", version: 8, effect: "load_added" };
    mocks.beginCommand.mockResolvedValueOnce({ kind: "replay", receipt });
    await expect(acceptTripOpportunity(
      tx() as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    )).resolves.toEqual({ ok: true, receipt });
    expect(mocks.readPlanningTrip).not.toHaveBeenCalled();

    mocks.beginCommand.mockResolvedValueOnce({ kind: "collision" });
    await expect(acceptTripOpportunity(
      tx() as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    )).resolves.toMatchObject({ ok: false, code: "idempotency_collision" });
  });

  it("re-runs capacity and refuses drift before persistence", async () => {
    mocks.capacity.mockReturnValue({
      capacityStatus: "exceeded",
      issues: [{ code: "capacity_exceeded", message: "Trailer full" }],
    });
    const result = await acceptTripOpportunity(
      tx() as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    );

    expect(result).toMatchObject({
      ok: false,
      code: "opportunity_not_eligible",
      details: { capacityStatus: "exceeded" },
    });
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it("refuses Trip-level blockers without planning or writes", async () => {
    mocks.prepare.mockReturnValue({
      status: "unavailable",
      blockers: [{ code: "resource_conflict", message: "Trailer unavailable" }],
    });
    const result = await acceptTripOpportunity(
      tx() as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input
    );

    expect(result).toMatchObject({
      ok: false,
      code: "opportunity_not_eligible",
      details: { blockers: [{ code: "resource_conflict" }] },
    });
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });
});
