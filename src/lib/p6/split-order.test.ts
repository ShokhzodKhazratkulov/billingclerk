import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { splitOrderTx } from "@/lib/p6/split-order";

const logActionCritical = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));

const actor = { orgId: "org1", userId: "u1", email: "a@b.com", role: "admin" } as const;
const updatedAt = new Date("2026-07-16T00:00:00Z");
const source = {
  id: "load1", orgId: "org1", orderId: "order1", splitSequence: 1, status: "Pending",
  driverId: "driver1",
  settledOnSettlementId: null, origin: "A", destination: "B", customerName: "Broker",
  customerId: null, dates: null, additionalNotes: null, carrierContact: null,
  carrierMC: null, carrierName: null, promisedDeliveryDate: null, distanceMiles: null,
  destinationAddress: null, destinationContact: null, destinationType: null,
  originAddress: null, originContact: null, originType: null, paymentTerms: "Net 30",
  pickupDate: null, deliveryDate: new Date("2026-09-15T00:00:00Z"), shipperAddress: null, shipperContact: null, specialInstructions: null,
  paymentMethod: "BILL",
};
const vehicles = [1, 2, 3].map((position) => ({
  id: `v${position}`, orgId: "org1", orderId: "order1", assignedLoadId: "load1",
  position, vehicleInfo: `Car ${position}`, rawVin: null, normalizedVin: null,
  vehicleType: null, vehicleColor: null, vehicleWeight: null, vehicleDimensions: null,
  vehicleLotNumber: null, source: "manual", needsReview: false, voidedAt: null,
}));

function fakeTx(overrides: {
  updatedAt?: Date;
  selectedVehicles?: typeof vehicles;
  sourceAfterLock?: typeof source;
  driverActive?: boolean;
  settledTripMemberships?: number;
} = {}) {
  const loadFindFirst = vi.fn(async (query: { select?: Record<string, unknown> }) =>
    query.select
      ? { orderId: source.orderId, driverId: source.driverId }
      : (overrides.sourceAfterLock ?? source)
  );
  return {
    codCollection: { count: vi.fn(async () => 0) },
    $executeRaw: vi.fn(async () => 0),
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([{ capable: true }])
      .mockResolvedValueOnce([
        { id: "driver1", truckId: "truck1", trailerId: "trailer1" },
        { id: "driver2", truckId: "truck2", trailerId: "trailer2" },
      ])
      .mockResolvedValueOnce([{ id: "order1" }])
      .mockResolvedValueOnce([{ id: "load1" }])
      .mockResolvedValue([]),
    order: {
      findFirst: vi.fn(async () => ({
        id: "order1", updatedAt: overrides.updatedAt ?? updatedAt,
        financials: { grossRate: 100_00, invoiceStatus: "Pending", invoiceNumber: null, qboDocId: null },
      })),
      update: vi.fn(async () => ({})),
    },
    load: {
      findFirst: loadFindFirst,
      aggregate: vi.fn(async () => ({ _max: { splitSequence: 1 } })),
      count: vi.fn(async () => 1),
      create: vi.fn(async () => ({ id: "load2" })),
      update: vi.fn(async () => ({})),
    },
    vehicle: {
      findMany: vi.fn(async () => overrides.selectedVehicles ?? vehicles),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    loadInspection: { count: vi.fn(async () => 0) },
    settlementLine: { count: vi.fn(async () => 0) },
    tripLoad: { count: vi.fn(async () => overrides.settledTripMemberships ?? 0) },
    loadCheckin: { count: vi.fn(async () => 0) },
    driver: {
      findFirst: vi.fn(async () => overrides.driverActive === false
        ? null
        : {
            id: "driver2",
            name: "Driver 2",
            truckId: "truck2",
            trailerId: "trailer2",
          }),
    },
    loadCompensation: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      upsert: vi.fn(async () => ({})),
      create: vi.fn(async () => ({})),
    },
    tripCompensationLoad: {
      findFirst: vi.fn(async () => null),
    },
  } as unknown as Prisma.TransactionClient & Record<string, ReturnType<typeof vi.fn>>;
}

const input = {
  orderId: "order1", sourceLoadId: "load1", selectedVehicleIds: ["v3"],
  newDriverId: "driver2", expectedOrderUpdatedAt: updatedAt,
  sourceAllocation: { allocatedGrossCents: 6_000, driverPayCents: 4_000 },
  newAllocation: { allocatedGrossCents: 4_000, driverPayCents: 3_000 },
  route: "test",
};

describe("splitOrderTx", () => {
  beforeEach(() => vi.clearAllMocks());

  it("moves only reviewed Vehicles and confirms exact canonical compensations", async () => {
    const tx = fakeTx();
    const result = await splitOrderTx(tx, actor, input);
    expect(result).toEqual({ ok: true, sourceLoadId: "load1", newLoadId: "load2", splitSequence: 2 });
    expect(tx.vehicle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ["v3"] }, assignedLoadId: "load1" }),
      data: { assignedLoadId: "load2" },
    }));
    expect(tx.loadCompensation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ allocatedGrossCents: 6_000, driverPayCents: 4_000, netProfitCents: 2_000, allocationStatus: "Confirmed" }),
    }));
    expect(tx.loadCompensation.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ allocatedGrossCents: 4_000, driverPayCents: 3_000, netProfitCents: 1_000, allocationStatus: "Confirmed" }),
    }));
    expect(tx.load.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        driverId: "driver2",
        driverAssigned: "Driver 2",
        truckId: "truck2",
        trailerId: "trailer2",
        deliveryDate: source.deliveryDate,
      }),
    }));
    expect(logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: "order.split.confirm", entityId: "order1" }),
      tx
    );
  });

  it("uses non-locking discovery, then Driver -> Order -> Load, then authoritative reads", async () => {
    const tx = fakeTx();

    await expect(splitOrderTx(tx, actor, input)).resolves.toMatchObject({ ok: true });

    const sql = vi.mocked(tx.$queryRaw).mock.calls.map(([query]) => sqlText(query));
    const driverLock = sql.findIndex((text) => text.includes('FROM public."Driver"'));
    const orderLock = sql.findIndex((text) => text.includes('FROM "Order"'));
    const loadLock = sql.findIndex((text) => text.includes('FROM "Load"'));
    expect(driverLock).toBeGreaterThanOrEqual(0);
    expect(driverLock).toBeLessThan(orderLock);
    expect(orderLock).toBeLessThan(loadLock);
    expect(vi.mocked(tx.load.findFirst).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(tx.$queryRaw).mock.invocationCallOrder[driverLock]);
    expect(vi.mocked(tx.load.findFirst).mock.invocationCallOrder[1])
      .toBeGreaterThan(vi.mocked(tx.$queryRaw).mock.invocationCallOrder[loadLock]);
  });

  it.each([
    ["driver", { ...source, driverId: "driver_concurrent" }],
    ["order", { ...source, orderId: "order_concurrent" }],
  ] as const)("aborts stale when the source %s changes before the authoritative reread", async (_field, changed) => {
    const tx = fakeTx({ sourceAfterLock: changed });

    await expect(splitOrderTx(tx, actor, input)).resolves.toEqual({
      ok: false,
      reason: "STALE",
    });
    expect(tx.driver.findFirst).not.toHaveBeenCalled();
    expect(tx.load.create).not.toHaveBeenCalled();
  });

  it("re-reads the locked new Driver as Active before creating the split Load", async () => {
    const tx = fakeTx({ driverActive: false });

    await expect(splitOrderTx(tx, actor, input)).resolves.toEqual({
      ok: false,
      reason: "DRIVER_NOT_FOUND",
    });
    expect(tx.driver.findFirst).toHaveBeenCalledWith({
      where: { id: "driver2", orgId: "org1", status: "Active" },
      select: { id: true, name: true, truckId: true, trailerId: true },
    });
    expect(tx.load.create).not.toHaveBeenCalled();
  });

  it("refuses to split a load whose Trip has already been settled", async () => {
    const tx = fakeTx({ settledTripMemberships: 1 });

    await expect(splitOrderTx(tx, actor, input)).resolves.toEqual({
      ok: false,
      reason: "PROTECTED_EVIDENCE",
    });
    expect(tx.load.create).not.toHaveBeenCalled();
  });

  it("propagates an audit failure so the caller transaction cannot commit the split", async () => {
    const tx = fakeTx();
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(splitOrderTx(tx, actor, input)).rejects.toThrow("audit unavailable");
    expect(tx.load.create).toHaveBeenCalledTimes(1);
    expect(tx.loadCompensation.create).toHaveBeenCalledTimes(1);
  });

  it("rejects moving every Vehicle before creating a Load", async () => {
    const tx = fakeTx();
    const result = await splitOrderTx(tx, actor, { ...input, selectedVehicleIds: ["v1", "v2", "v3"] });
    expect(result).toEqual({ ok: false, reason: "ALL_VEHICLES" });
    expect(tx.load.create).not.toHaveBeenCalled();
  });

  it("rejects a stale reviewed snapshot under the Order lock", async () => {
    const tx = fakeTx({ updatedAt: new Date("2026-07-16T00:01:00Z") });
    await expect(splitOrderTx(tx, actor, input)).resolves.toEqual({ ok: false, reason: "STALE" });
    expect(tx.load.create).not.toHaveBeenCalled();
  });

  it("refuses to split until the bridge-aware database capability is installed", async () => {
    const tx = fakeTx();
    vi.mocked(tx.$queryRaw).mockReset()
      .mockResolvedValueOnce([{ capable: false }]);
    await expect(splitOrderTx(tx, actor, input)).resolves.toEqual({
      ok: false, reason: "COMPATIBILITY_WRITER_ACTIVE",
    });
    expect(tx.load.create).not.toHaveBeenCalled();
  });
});

function sqlText(value: unknown): string {
  if (Array.isArray(value)) return value.join("?");
  if (value && typeof value === "object" && "strings" in value) {
    return (value as { strings: readonly string[] }).strings.join("?");
  }
  return String(value);
}
