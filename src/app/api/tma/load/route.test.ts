import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireTma = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-tma", () => ({ requireTma: (...a: unknown[]) => requireTma(...a) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (...a: unknown[]) => withOrg(...a) }));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

import { GET } from "./route";

const DRIVER_CTX = { orgId: "org_1", role: "driver", driverId: "driver-1", telegramId: "42" };
const OWNER_CTX = { orgId: "org_1", role: "owner", driverId: null, telegramId: "43" };

function request(url: string): never {
  return ({ url } as never);
}

function txForLoad(load: unknown, vehicleInspection: ReturnType<typeof vi.fn> | null = null) {
  return {
    load: {
      findFirst: vi.fn().mockResolvedValue(load),
    },
    loadInspection: {
      findFirst: vi.fn().mockResolvedValue(vehicleInspection),
    },
    inspectionPhoto: {
      count: vi.fn().mockResolvedValue(0),
    },
    inspectionDamage: {
      count: vi.fn().mockResolvedValue(0),
    },
    loadCheckin: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  } as const;
}

afterEach(() => vi.clearAllMocks());

beforeEach(() => {
  requireTma.mockResolvedValue(DRIVER_CTX);
});

describe("GET /api/tma/load", () => {
  it("passes through TMA auth failures", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    const res = await GET(request("https://app.test/api/tma/load?id=load_1"));
    expect(res.status).toBe(401);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("requires id", async () => {
    const res = await GET(request("https://app.test/api/tma/load"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: "id required" });
  });

  it("returns 404 for an inaccessible load", async () => {
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(txForLoad(null)));
    const res = await GET(request("https://app.test/api/tma/load?id=load_1"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Load not found" });
  });

  it("scopes the load lookup by driverId for a driver ctx", async () => {
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(txForLoad(null)));
    const tx = txForLoad(null);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    await GET(request("https://app.test/api/tma/load?id=load_1"));

    expect(tx.load.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "load_1",
          orgId: "org_1",
          driverId: "driver-1",
        }),
      })
    );
  });

  it("does NOT scope the load lookup by driverId for an owner ctx", async () => {
    requireTma.mockResolvedValue(OWNER_CTX);
    const tx = txForLoad(null);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    await GET(request("https://app.test/api/tma/load?id=load_1"));

    expect(tx.load.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "load_1",
          orgId: "org_1",
        }),
      })
    );
    const calledWhere = (tx.load.findFirst as ReturnType<typeof vi.fn>).mock.calls[0][0]?.where;
    expect(calledWhere).not.toHaveProperty("driverId");
  });

  it("uses single-vehicle fallback when vehicleId is present-but-empty", async () => {
    const load = {
      id: "load_1",
      loadNumber: "100",
      status: "Pending",
      origin: "ATL",
      destination: "MIA",
      originAddress: null,
      destinationAddress: null,
      pickupDate: null,
      deliveryDate: null,
      promisedDeliveryDate: null,
      vehicleInfo: null,
      vehicleColor: null,
      vehicleType: null,
      vin: null,
      pickupNotes: null,
      deliveryNotes: null,
      specialInstructions: null,
      customerName: null,
      delayReason: null,
      delayedAt: null,
      assignedVehicles: [{ id: "veh_1", position: 1, vehicleInfo: "Truck", rawVin: null, vehicleColor: null }],
    };

    const tx = txForLoad(load);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const res = await GET(request("https://app.test/api/tma/load?id=load_1&vehicleId="));
    expect(res.status).toBe(200);

    expect(tx.loadInspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org_1",
          loadId: "load_1",
          vehicleId: "veh_1",
          status: { not: "Voided" },
        },
      })
    );
  });

  it("trims vehicleId whitespace and still uses single-vehicle fallback", async () => {
    const load = {
      id: "load_1",
      loadNumber: "100",
      status: "Pending",
      origin: "ATL",
      destination: "MIA",
      originAddress: null,
      destinationAddress: null,
      pickupDate: null,
      deliveryDate: null,
      promisedDeliveryDate: null,
      vehicleInfo: null,
      vehicleColor: null,
      vehicleType: null,
      vin: null,
      pickupNotes: null,
      deliveryNotes: null,
      specialInstructions: null,
      customerName: null,
      delayReason: null,
      delayedAt: null,
      assignedVehicles: [{ id: "veh_1", position: 1, vehicleInfo: "Truck", rawVin: null, vehicleColor: null }],
    };

    const tx = txForLoad(load);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const res = await GET(request("https://app.test/api/tma/load?id=load_1&vehicleId=%20%20%20veh_1%20%20"));
    expect(res.status).toBe(200);

    expect(tx.loadInspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org_1",
          loadId: "load_1",
          vehicleId: "veh_1",
          status: { not: "Voided" },
        },
      })
    );
  });

  it("uses explicit vehicleId when provided", async () => {
    const load = {
      id: "load_1",
      loadNumber: "100",
      status: "Pending",
      origin: "ATL",
      destination: "MIA",
      originAddress: null,
      destinationAddress: null,
      pickupDate: null,
      deliveryDate: null,
      promisedDeliveryDate: null,
      vehicleInfo: null,
      vehicleColor: null,
      vehicleType: null,
      vin: null,
      pickupNotes: null,
      deliveryNotes: null,
      specialInstructions: null,
      customerName: null,
      delayReason: null,
      delayedAt: null,
      assignedVehicles: [
        { id: "veh_1", position: 1, vehicleInfo: "Truck 1", rawVin: null, vehicleColor: null },
        { id: "veh_2", position: 2, vehicleInfo: "Truck 2", rawVin: null, vehicleColor: null },
      ],
    };

    const tx = txForLoad(load);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const res = await GET(request("https://app.test/api/tma/load?id=load_1&vehicleId=veh_2"));
    expect(res.status).toBe(200);
    expect(tx.loadInspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org_1",
          loadId: "load_1",
          vehicleId: "veh_2",
          status: { not: "Voided" },
        },
      })
    );
  });

  it("keeps multi-vehicle lookups explicit as no inspection when vehicleId is omitted", async () => {
    const load = {
      id: "load_1",
      loadNumber: "100",
      status: "Pending",
      origin: "ATL",
      destination: "MIA",
      originAddress: null,
      destinationAddress: null,
      pickupDate: null,
      deliveryDate: null,
      promisedDeliveryDate: null,
      vehicleInfo: null,
      vehicleColor: null,
      vehicleType: null,
      vin: null,
      pickupNotes: null,
      deliveryNotes: null,
      specialInstructions: null,
      customerName: null,
      delayReason: null,
      delayedAt: null,
      assignedVehicles: [
        { id: "veh_1", position: 1, vehicleInfo: "Truck 1", rawVin: null, vehicleColor: null },
        { id: "veh_2", position: 2, vehicleInfo: "Truck 2", rawVin: null, vehicleColor: null },
      ],
    };

    const tx = txForLoad(load);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const res = await GET(request("https://app.test/api/tma/load?id=load_1"));
    expect(res.status).toBe(200);
    expect(tx.loadInspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org_1",
          loadId: "load_1",
          vehicleId: null,
          status: { not: "Voided" },
        },
      })
    );
  });
});
