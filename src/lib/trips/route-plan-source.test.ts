import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  readTripSettingsTx: vi.fn(),
  resolveTripCompensationPolicyTx: vi.fn(),
}));

vi.mock("./settings", () => ({
  readTripSettingsTx: mocks.readTripSettingsTx,
}));
vi.mock("./compensation-policy-server", () => ({
  resolveTripCompensationPolicyTx: mocks.resolveTripCompensationPolicyTx,
}));

import { readTripRouteSourceTx } from "./route-plan-server";

const plannedStartAt = new Date("2026-08-22T12:00:00.000Z");

function routeRow(allocationStatus: "Confirmed" | "Draft" = "Confirmed") {
  return {
    id: "trip-1",
    status: "Planning",
    version: 7,
    driverId: "driver-1",
    plannedStartAt,
    createdAt: new Date("2026-08-20T12:00:00.000Z"),
    startAnchorType: "Terminal",
    startAnchorName: "Home yard",
    startAnchorAddress: "1 Yard Way",
    startAnchorLat: 35.1,
    startAnchorLng: -90.1,
    endAnchorType: null,
    endAnchorName: null,
    endAnchorAddress: null,
    endAnchorLat: null,
    endAnchorLng: null,
    trailer: { nominalVehicleCapacity: 2 },
    stops: [
      {
        id: "pickup",
        sequence: 1,
        name: "Pickup",
        address: "10 Main St",
        city: "Memphis",
        state: "TN",
        postalCode: "38103",
        purpose: "Pickup",
        status: "Planned",
        latitude: 35.15,
        longitude: -90.05,
      },
      {
        id: "skipped",
        sequence: 2,
        name: "Skipped stop",
        address: null,
        city: null,
        state: null,
        postalCode: null,
        purpose: null,
        status: "Skipped",
        latitude: null,
        longitude: null,
      },
      {
        id: "delivery",
        sequence: 3,
        name: "Delivery",
        address: "20 Oak St",
        city: "Nashville",
        state: "TN",
        postalCode: "37201",
        purpose: "Delivery",
        status: "Planned",
        latitude: 36.16,
        longitude: -86.78,
      },
      {
        id: "cancelled",
        sequence: 4,
        name: "Cancelled stop",
        address: null,
        city: null,
        state: null,
        postalCode: null,
        purpose: null,
        status: "Cancelled",
        latitude: null,
        longitude: null,
      },
    ],
    movements: [{
      id: "movement-1",
      loadId: "load-1",
      vehicleId: "vehicle-1",
      pickupStopId: "pickup",
      deliveryStopId: "delivery",
      capacityUnits: 1,
      removedAt: null,
    }],
    tripLoads: [{
      load: {
          id: "load-1",
        compensation: {
          id: "compensation-1",
          allocatedGrossCents: 125_050,
          allocationStatus,
          updatedAt: new Date("2026-08-22T10:00:00.000Z"),
        },
      },
    }],
  };
}

function transactionWith(row: unknown) {
  const findFirst = vi.fn().mockResolvedValue(row);
  return {
    findFirst,
    tx: {
      trip: { findFirst },
      orgConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    } as unknown as Prisma.TransactionClient,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readTripSettingsTx.mockResolvedValue({
    tripsEnabled: true,
    fleetAssetsEnabled: true,
    defaultOperationsView: "trips",
    capacityOverrideRoles: [],
    requirePtiForRelease: false,
    driverPayEnabled: true,
    invalidKeys: [],
  });
  mocks.resolveTripCompensationPolicyTx.mockResolvedValue({
    row: {
      id: "policy-1",
      effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
      effectiveTo: null,
      updatedAt: new Date("2026-08-01T00:00:00.000Z"),
    },
    input: { id: "policy-1", basis: "PerMile", perMileCents: 125 },
  });
});

describe("readTripRouteSourceTx", () => {
  it("enforces the organization in the source read and fails closed when absent", async () => {
    const { tx, findFirst } = transactionWith(null);

    await expect(readTripRouteSourceTx(tx, "org-a", "trip-1", 7))
      .resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "trip-1", orgId: "org-a" },
    }));
    expect(mocks.resolveTripCompensationPolicyTx).not.toHaveBeenCalled();
  });

  it("rejects a stale snapshot before resolving driver pay", async () => {
    const row = routeRow();
    row.version = 8;
    const { tx } = transactionWith(row);

    await expect(readTripRouteSourceTx(tx, "org-a", "trip-1", 7))
      .rejects.toMatchObject({ code: "trip_route_stale" });
    expect(mocks.resolveTripCompensationPolicyTx).not.toHaveBeenCalled();
  });

  it("shapes active stops, anchors, load links, gross, capacity, and pay policy", async () => {
    const { tx } = transactionWith(routeRow());

    const source = await readTripRouteSourceTx(tx, "org-a", "trip-1", 7);

    expect(source).toMatchObject({
      tripId: "trip-1",
      tripVersion: 7,
      grossCents: 125_050,
      driverPayEnabled: true,
      policy: { id: "policy-1", basis: "PerMile", perMileCents: 125 },
      sourceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      nominalCapacity: 2,
      compensationContext: { loadCount: 1, vehicleCount: 1, stopCount: 3 },
    });
    expect(source?.allStopIds).toEqual(["pickup", "skipped", "delivery", "cancelled"]);
    expect(source?.points.map(({ id }) => id)).toEqual([
      "trip-1:start-anchor",
      "pickup",
      "delivery",
    ]);
    expect(source?.points[1]).toMatchObject({
      address: "10 Main St, Memphis TN 38103",
      loadIds: ["load-1"],
    });
    expect(mocks.readTripSettingsTx).toHaveBeenCalledWith(tx, "org-a");
    expect(mocks.resolveTripCompensationPolicyTx).toHaveBeenCalledWith(
      tx,
      "org-a",
      "driver-1",
      plannedStartAt
    );
  });

  it("withholds gross and contribution inputs until every allocation is confirmed", async () => {
    const { tx } = transactionWith(routeRow("Draft"));

    const source = await readTripRouteSourceTx(tx, "org-a", "trip-1", 7);

    expect(source?.grossCents).toBeNull();
  });

  it("does not resolve a pay policy when organization Trip pay is disabled", async () => {
    mocks.readTripSettingsTx.mockResolvedValue({
      tripsEnabled: true,
      fleetAssetsEnabled: true,
      defaultOperationsView: "trips",
      capacityOverrideRoles: [],
      requirePtiForRelease: false,
      driverPayEnabled: false,
      invalidKeys: [],
    });
    const { tx } = transactionWith(routeRow());

    const source = await readTripRouteSourceTx(tx, "org-a", "trip-1", 7);

    expect(source?.driverPayEnabled).toBe(false);
    expect(source?.policy).toBeNull();
    expect(mocks.resolveTripCompensationPolicyTx).not.toHaveBeenCalled();
  });
});
