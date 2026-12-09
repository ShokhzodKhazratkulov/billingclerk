import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const logActionCritical = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));

import { replaceLoadVehiclesTx } from "@/lib/p6/vehicle-writer";

const actor = {
  orgId: "org1",
  userId: "u1",
  email: "admin@example.com",
  role: "admin",
};
const updatedAt = new Date("2026-08-12T12:00:00Z");
const vehicle = {
  id: "vehicle1",
  orgId: "org1",
  orderId: "order1",
  assignedLoadId: "load1",
  position: 1,
  vehicleInfo: "2024 Honda Accord",
  rawVin: "1HGCM82633A004352",
  normalizedVin: "1HGCM82633A004352",
  vehicleType: null,
  vehicleColor: null,
  vehicleWeight: null,
  vehicleDimensions: null,
  vehicleLotNumber: null,
  source: "manual",
  needsReview: false,
  voidedAt: null,
};

function fakeTx() {
  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([{ id: "order1" }])
      .mockResolvedValueOnce([{ enabled: true }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "load1" }]),
    order: {
      findFirst: vi.fn(async () => ({ id: "order1", updatedAt, needsReview: false })),
      update: vi.fn(async () => ({ updatedAt: new Date("2026-08-12T12:01:00Z") })),
    },
    load: {
      findFirst: vi.fn(async () => ({
        id: "load1",
        createdAt: new Date("2026-08-01T00:00:00Z"),
        settledOnSettlementId: null,
        needsReview: false,
      })),
      update: vi.fn(async () => ({})),
    },
    vehicle: {
      findMany: vi.fn(async () => [vehicle]),
      count: vi.fn(async () => 0),
      update: vi.fn(async () => ({})),
      create: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    loadInspection: { count: vi.fn(async () => 0) },
    claim: { count: vi.fn(async () => 0) },
    settlementLine: { count: vi.fn(async () => 0) },
    tripLoad: { count: vi.fn(async () => 0) },
    orderFinancials: {
      findFirst: vi.fn<() => Promise<{
        invoiceStatus: string;
        invoiceNumber: string | null;
        qboDocId: string | null;
      } | null>>(async () => ({ invoiceStatus: "Pending", invoiceNumber: null, qboDocId: null })),
    },
  };
  return tx as unknown as Prisma.TransactionClient & typeof tx;
}

describe("replaceLoadVehiclesTx critical audit", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses a VIN already assigned to a sibling load under the same Order lock", async () => {
    const tx = fakeTx();
    tx.vehicle.findMany.mockResolvedValueOnce([vehicle]).mockResolvedValueOnce([vehicle, { ...vehicle, id: "sibling", assignedLoadId: "load2", rawVin: "1HGCM82633A004357" }]);
    await expect(replaceLoadVehiclesTx(tx, actor, {
      orderId: "order1", loadId: "load1", expectedOrderUpdatedAt: updatedAt,
      vehicles: [{ id: vehicle.id, rawVin: "1HGCM82633A004357" }], route: "test",
    })).resolves.toEqual({ ok: false, reason: "DUPLICATE_VIN" });
    expect(tx.vehicle.update).not.toHaveBeenCalled();
  });

  it("propagates a missing audit receipt so the caller transaction cannot commit vehicle edits", async () => {
    const tx = fakeTx();
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(replaceLoadVehiclesTx(tx, actor, {
      orderId: "order1",
      loadId: "load1",
      expectedOrderUpdatedAt: updatedAt,
      vehicles: [{
        id: "vehicle1",
        vehicleInfo: vehicle.vehicleInfo,
        rawVin: vehicle.rawVin,
      }],
      route: "PUT /api/orders/[id]/vehicles",
    })).rejects.toThrow("audit unavailable");

    expect(tx.load.update).toHaveBeenCalledTimes(1);
    expect(tx.order.update).toHaveBeenCalledTimes(1);
    expect(logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: "order.vehicles.replace", entityId: "order1" }),
      tx
    );
  });

  it("refuses to REMOVE a vehicle any claim cites (ANY status — the Claim → Vehicle RESTRICT FK is status-blind; SAF-4a R1-F1)", async () => {
    const tx = fakeTx();
    tx.claim.count.mockResolvedValue(1);
    // Two active vehicles on the load; the edit keeps only vehicle1 by id, so
    // vehicle2 is a REMOVAL — which protected evidence forbids.
    const vehicle2 = { ...vehicle, id: "vehicle2", position: 2, rawVin: "1FTFW1E50PFA00002", normalizedVin: "1FTFW1E50PFA00002" };
    tx.vehicle.findMany.mockResolvedValue([vehicle, vehicle2]);

    await expect(replaceLoadVehiclesTx(tx, actor, {
      orderId: "order1",
      loadId: "load1",
      expectedOrderUpdatedAt: updatedAt,
      vehicles: [{ id: "vehicle1", vehicleInfo: vehicle.vehicleInfo, rawVin: vehicle.rawVin }],
      route: "PUT /api/orders/[id]/vehicles",
    })).resolves.toEqual({ ok: false, reason: "PROTECTED_REMOVAL" });

    expect(tx.claim.count).toHaveBeenCalledWith({ where: { orgId: "org1", loadId: "load1" } });
    expect(tx.vehicle.deleteMany).not.toHaveBeenCalled();
  });

  it("does not invent protected evidence when an unbilled Order has no financials row", async () => {
    const tx = fakeTx();
    tx.orderFinancials.findFirst.mockResolvedValue(null);

    await expect(replaceLoadVehiclesTx(tx, actor, {
      orderId: "order1",
      loadId: "load1",
      expectedOrderUpdatedAt: updatedAt,
      vehicles: [
        { id: "vehicle1", vehicleInfo: vehicle.vehicleInfo, rawVin: vehicle.rawVin },
        { vehicleInfo: "2023 Ford F-150", rawVin: "1FTFW1E50PFA00002" },
      ],
      route: "PUT /api/orders/[id]/vehicles",
    })).resolves.toMatchObject({ vehicles: expect.any(Array) });

    expect(tx.vehicle.create).toHaveBeenCalled();
  });
});
