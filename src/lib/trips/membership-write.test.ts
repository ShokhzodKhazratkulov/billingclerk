import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claimVersion: vi.fn(),
  storeCommand: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("./write-core", () => ({
  claimPlanningTripVersion: mocks.claimVersion,
  staleAfterClaim: (currentVersion: number) => ({
    ok: false,
    code: "stale_version",
    message: "stale",
    currentVersion,
  }),
  receiptFor: (trip: { id: string; tripNumber: string; status: string }, version: number, effect: string, subjectId: string) => ({
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    status: trip.status,
    version,
    effect,
    subjectId,
  }),
}));
vi.mock("./command-store", () => ({ storeTripCommand: mocks.storeCommand }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.audit }));

import { commitTripMembership } from "./membership-write";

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

function tx() {
  return {
    $executeRaw: vi.fn().mockResolvedValue(2),
    tripLoad: { create: vi.fn().mockResolvedValue({ id: "membership-1" }) },
    tripStop: {
      createMany: vi.fn().mockResolvedValue({ count: 2 }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    vehicleMovement: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
  };
}

const newStops = [
  { id: "pickup", sequence: 1, locationType: null, purpose: "Pickup", name: "P", address: null, latitude: 40, longitude: -75 },
  { id: "delivery", sequence: 4, locationType: null, purpose: "Delivery", name: "D", address: null, latitude: 41, longitude: -74 },
];
const movements = [{
  vehicleId: "vehicle-1",
  pickupStopId: "pickup",
  deliveryStopId: "delivery",
  capacityUnits: 1,
}];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.claimVersion.mockResolvedValue(8);
});

describe("commitTripMembership", () => {
  it("parks first, writes one complete membership, then one command and audit receipt", async () => {
    const client = tx();
    const result = await commitTripMembership(
      client as unknown as Prisma.TransactionClient,
      actor,
      {
        trip,
        tripId: "trip-1",
        loadId: "load-1",
        requestId: "request-1",
        expectedVersion: 7,
        command: "add_load",
        payloadHash: "hash",
        existingStops: [{ id: "stop-1", sequence: 1 }, { id: "stop-2", sequence: 2 }],
        finalStopOrderIds: ["pickup", "stop-1", "stop-2", "delivery"],
        newStops,
        movements,
        auditRoute: "/api/trips/trip-1/opportunities/accept",
      }
    );

    expect(result).toMatchObject({ ok: true, receipt: { effect: "load_added", version: 8 } });
    expect(client.$executeRaw).toHaveBeenCalledTimes(1);
    expect(client.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      client.tripLoad.create.mock.invocationCallOrder[0]
    );
    expect(client.tripStop.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ id: "pickup", sequence: 1, orgId: "org-a", tripId: "trip-1" }),
        expect.objectContaining({ id: "delivery", sequence: 4, orgId: "org-a", tripId: "trip-1" }),
      ]),
    });
    expect(client.tripStop.updateMany.mock.calls).toEqual([
      [{ where: { id: "stop-1", orgId: "org-a", tripId: "trip-1" }, data: { sequence: 2 } }],
      [{ where: { id: "stop-2", orgId: "org-a", tripId: "trip-1" }, data: { sequence: 3 } }],
    ]);
    expect(client.vehicleMovement.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.storeCommand).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });

  it("keeps the generic append path complete without parking or resequencing", async () => {
    const client = tx();
    const result = await commitTripMembership(
      client as unknown as Prisma.TransactionClient,
      actor,
      {
        trip,
        tripId: "trip-1",
        loadId: "load-1",
        requestId: "request-1",
        expectedVersion: 7,
        command: "add_load",
        payloadHash: "hash",
        newStops,
        movements,
        auditRoute: "/api/trips/trip-1/loads",
      }
    );

    expect(result.ok).toBe(true);
    expect(client.$executeRaw).not.toHaveBeenCalled();
    expect(client.tripStop.updateMany).not.toHaveBeenCalled();
    expect(client.tripStop.createMany).toHaveBeenCalledTimes(1);
    expect(client.vehicleMovement.createMany).toHaveBeenCalledTimes(1);
  });

  it("does not write partial state when the version claim loses", async () => {
    mocks.claimVersion.mockResolvedValue(null);
    const client = tx();
    const result = await commitTripMembership(
      client as unknown as Prisma.TransactionClient,
      actor,
      {
        trip,
        tripId: "trip-1",
        loadId: "load-1",
        requestId: "request-1",
        expectedVersion: 7,
        command: "add_load",
        payloadHash: "hash",
        newStops,
        movements,
        auditRoute: "/api/trips/trip-1/loads",
      }
    );

    expect(result).toMatchObject({ ok: false, code: "stale_version" });
    expect(client.tripLoad.create).not.toHaveBeenCalled();
    expect(client.tripStop.createMany).not.toHaveBeenCalled();
    expect(mocks.storeCommand).not.toHaveBeenCalled();
  });

  it("never stores a success receipt after a child write fails", async () => {
    const client = tx();
    client.vehicleMovement.createMany.mockRejectedValue(new Error("movement failed"));
    await expect(commitTripMembership(
      client as unknown as Prisma.TransactionClient,
      actor,
      {
        trip,
        tripId: "trip-1",
        loadId: "load-1",
        requestId: "request-1",
        expectedVersion: 7,
        command: "add_load",
        payloadHash: "hash",
        newStops,
        movements,
        auditRoute: "/accept",
      }
    )).rejects.toThrow("movement failed");
    expect(mocks.storeCommand).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
