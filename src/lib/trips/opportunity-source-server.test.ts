import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readTripRouteSourceTx: vi.fn(),
  readTripResourceConflicts: vi.fn(),
}));

vi.mock("./route-plan-server", () => ({
  readTripRouteSourceTx: mocks.readTripRouteSourceTx,
  routableTripRoutePoints: (source: { points: unknown[] }) => ({ points: source.points }),
}));
vi.mock("./resource-availability", () => ({
  readTripResourceConflicts: mocks.readTripResourceConflicts,
}));

import { readTripOpportunitySourceTx } from "./opportunity-source-server";

const route = {
  tripId: "trip-1",
  tripVersion: 7,
  sourceFingerprint: "a".repeat(64),
  status: "Planning",
  points: [
    {
      id: "stop-1",
      kind: "stop",
      sequence: 1,
      label: "A",
      address: null,
      purpose: "Pickup",
      latitude: 40,
      longitude: -75,
      loadIds: ["current-load"],
    },
    {
      id: "stop-2",
      kind: "stop",
      sequence: 2,
      label: "B",
      address: null,
      purpose: "Delivery",
      latitude: 40,
      longitude: -74,
      loadIds: ["current-load"],
    },
  ],
  allStopIds: ["stop-1", "stop-2"],
  capacity: {
    timeline: [
      { stopId: "stop-1", sequence: 1, pickedUpUnits: 1, deliveredUnits: 0, onboardAfter: 1, exceedsNominalCapacity: false },
      { stopId: "stop-2", sequence: 2, pickedUpUnits: 0, deliveredUnits: 1, onboardAfter: 0, exceedsNominalCapacity: false },
    ],
    activeMovementCount: 1,
    peakOnboard: 1,
    finalOnboard: 0,
    nominalCapacity: 2,
    capacityStatus: "within",
    issues: [],
  },
  movements: [{
    id: "movement-1",
    vehicleId: "vehicle-current",
    pickupStopId: "stop-1",
    deliveryStopId: "stop-2",
    capacityUnits: 1,
    removedAt: null,
  }],
  nominalCapacity: 2,
  grossCents: 200_000,
  driverPayEnabled: false,
  policy: null,
  compensationContext: { loadCount: 1, vehicleCount: 1, stopCount: 2 },
};

const trip = {
  id: "trip-1",
  version: 7,
  status: "Planning",
  driverId: "driver-1",
  truckId: "truck-1",
  trailerId: "trailer-1",
  plannedStartAt: new Date("2026-08-23T00:00:00.000Z"),
  plannedEndAt: new Date("2026-08-24T23:59:59.000Z"),
  settledOnSettlementId: null,
  driver: { id: "driver-1", status: "Active", availabilityStatus: "Available" },
  truck: { id: "truck-1", status: "Active", archivedAt: null },
  trailer: {
    id: "trailer-1",
    status: "Active",
    archivedAt: null,
    nominalVehicleCapacity: 2,
  },
};

function candidate(grossCents = 100_000) {
  return {
    id: "load-available",
    loadNumber: "L-2",
    customerName: "Broker",
    origin: "C",
    originAddress: "1 Main",
    originLat: 40,
    originLng: -74.8,
    destination: "D",
    destinationAddress: "2 Main",
    destLat: 40,
    destLng: -74.2,
    status: "Pending",
    vehicleCount: 1,
    driverId: null,
    pickupDate: new Date("2026-08-23T00:00:00.000Z"),
    promisedDeliveryDate: new Date("2026-08-24T00:00:00.000Z"),
    settledOnSettlementId: null,
    compensation: { allocatedGrossCents: grossCents, allocationStatus: "Confirmed" },
    driverWorkflow: null,
    assignedVehicles: [{ id: "vehicle-2" }],
  };
}

function tx(loadRows = [candidate()]) {
  return {
    $queryRaw: vi.fn().mockResolvedValue(loadRows.map(({ id }) => ({ id }))),
    trip: {
      findFirst: vi.fn().mockResolvedValue(trip),
      update: vi.fn(),
    },
    load: {
      findMany: vi.fn().mockResolvedValue(loadRows),
      update: vi.fn(),
    },
    settlementLine: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
    },
  };
}

function sqlText(value: unknown): string {
  if (value && typeof value === "object" && "strings" in value) {
    return (value as { strings: readonly string[] }).strings.join("?");
  }
  return String(value);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readTripRouteSourceTx.mockResolvedValue(route);
  mocks.readTripResourceConflicts.mockResolvedValue([]);
});

describe("readTripOpportunitySourceTx", () => {
  it("reads only tenant-scoped unplanned Haulspan loads and performs no write", async () => {
    const client = tx();
    const result = await readTripOpportunitySourceTx(
      client as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-1",
      7
    );

    expect(result).toMatchObject({
      tripId: "trip-1",
      tripVersion: 7,
      tripStartDay: "2026-08-23",
      tripEndDay: "2026-08-24",
      blockers: [],
      loads: [{
        loadId: "load-available",
        billingHref: "/billing?load=load-available",
        grossCents: 100_000,
      }],
    });
    expect(result?.sourceFingerprint).toMatch(/^[a-f0-9]{64}$/);
    const query = sqlText(client.$queryRaw.mock.calls[0]?.[0]);
    expect(query).toContain('load."status" = \'Pending\'');
    expect(query).toContain('load."driverId" IS NULL');
    expect(query).toContain('load."settledOnSettlementId" IS NULL');
    expect(query).toContain('FROM "SettlementLine" line');
    expect(query).toContain('FROM "TripLoad" membership');
    expect(query).toContain('FROM "LoadWorkflow" workflow');
    expect(client.load.findMany).toHaveBeenCalledWith({
      where: { orgId: "org-a", id: { in: ["load-available"] } },
      select: expect.any(Object),
    });
    expect(client.trip.update).not.toHaveBeenCalled();
    expect(client.load.update).not.toHaveBeenCalled();
    expect(client.settlementLine.create).not.toHaveBeenCalled();
  });

  it("fails closed when the Trip is outside the organization", async () => {
    mocks.readTripRouteSourceTx.mockResolvedValue(null);
    const client = tx();
    client.trip.findFirst.mockResolvedValue(null);

    await expect(readTripOpportunitySourceTx(
      client as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-foreign",
      7
    )).resolves.toBeNull();
    expect(mocks.readTripRouteSourceTx).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-foreign",
      7
    );
  });

  it("fingerprints load money changes even when the Trip version is unchanged", async () => {
    const first = await readTripOpportunitySourceTx(
      tx([candidate(100_000)]) as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-1",
      7
    );
    const second = await readTripOpportunitySourceTx(
      tx([candidate(125_000)]) as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-1",
      7
    );

    expect(first?.tripVersion).toBe(second?.tripVersion);
    expect(first?.sourceFingerprint).not.toBe(second?.sourceFingerprint);
  });

  it("keeps the fingerprint stable when unordered movement reads change order", async () => {
    const otherMovement = {
      ...route.movements[0],
      id: "movement-2",
      vehicleId: "vehicle-other",
    };
    mocks.readTripRouteSourceTx
      .mockResolvedValueOnce({ ...route, movements: [route.movements[0], otherMovement] })
      .mockResolvedValueOnce({ ...route, movements: [otherMovement, route.movements[0]] });
    const first = await readTripOpportunitySourceTx(
      tx() as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-1",
      7
    );
    const second = await readTripOpportunitySourceTx(
      tx() as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-1",
      7
    );

    expect(first?.sourceFingerprint).toBe(second?.sourceFingerprint);
  });

  it("hard-refuses inactive or conflicting Trip resources before routing", async () => {
    const client = tx();
    client.trip.findFirst.mockResolvedValue({
      ...trip,
      driver: { ...trip.driver, status: "Inactive" },
    });
    mocks.readTripResourceConflicts.mockResolvedValue([{
      resource: "truck",
      code: "trip_overlap",
      message: "Truck is already reserved on T-9.",
    }]);
    const result = await readTripOpportunitySourceTx(
      client as unknown as Prisma.TransactionClient,
      "org-a",
      "trip-1",
      7
    );

    expect(result?.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "driver_inactive" }),
      expect.objectContaining({ code: "resource_conflict" }),
    ]));
  });
});
