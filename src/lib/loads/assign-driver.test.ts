import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const collaborators = vi.hoisted(() => ({
  guard: vi.fn(),
  reconcile: vi.fn(async () => {}),
  notify: vi.fn(),
  sync: vi.fn(async () => ({})),
  lockOwner: vi.fn(async () => {}),
  readOwner: vi.fn(),
}));

vi.mock("@/lib/mobile/load-assignment-server", () => ({
  guardLoadWorkflowReassignment: collaborators.guard,
  reconcileAssignedWorkflow: collaborators.reconcile,
  scheduleNewLoadAssignmentNotification: collaborators.notify,
}));
vi.mock("@/lib/p6/legacy-sync", () => ({
  syncLegacyLoadAggregateTx: collaborators.sync,
}));
vi.mock("@/lib/trips/ownership", () => ({
  takeLoadOwnerLock: collaborators.lockOwner,
  readActiveTripOwner: collaborators.readOwner,
}));

let currentTx: ReturnType<typeof txFixture>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, run: (tx: unknown) => unknown) => run(currentTx)),
}));

import { CriticalAuditError } from "@/lib/audit-critical";
import { assignLoadDriver, assignLoadDriverTx } from "./assign-driver";

const actor = {
  orgId: "org_1",
  userId: "system:telegram:555",
  email: "telegram@system.local",
  role: "system",
};

type AuditCreateInput = {
  data: { action: string; userId: string; changes: string };
};

function txFixture(options: {
  driverStatus?: "Active" | "Inactive";
  paymentMethod?: "BILL" | "COP" | "COD";
  collectionReported?: boolean;
  driverDisappeared?: boolean;
  workflowBlocked?: boolean;
  settlementLines?: number;
  settledTripMemberships?: number;
  settledId?: string | null;
  orderLoadCount?: number;
  auditFails?: boolean;
  assignmentChanged?: boolean;
  tripOwned?: boolean;
} = {}) {
  const financials = {
    grossRate: 100_000,
    driverPay: 60_000,
    netProfit: 40_000,
  };
  const current = {
    id: "load_1",
    orgId: "org_1",
    orderId: null,
    loadNumber: "L-1",
    status: "Pending",
    paymentMethod: options.paymentMethod ?? "BILL",
    collectionAmountCents: options.paymentMethod === "COP" ? 22500 : null,
    vehicleInfo: "Sedan",
    origin: "Dallas, TX",
    destination: "Austin, TX",
    pickupDate: new Date("2026-08-12T00:00:00Z"),
    driverId: "driver_old",
    driverAssigned: "Old Driver",
    truckId: "truck_old",
    trailerId: "trailer_old",
    settledOnSettlementId: options.settledId ?? null,
    driverWorkflow: null,
    order: { _count: { loads: options.orderLoadCount ?? 1 } },
    financials,
  };
  const driver = {
    id: "driver_new",
    name: "New Driver",
    status: "Active",
    marginPercent: 20,
    truckId: "truck_new",
    trailerId: "trailer_new",
  };
  const lockedCurrent = options.assignmentChanged
    ? { ...current, driverId: "driver_concurrent" }
    : current;
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const allocation = (data.financials as {
      update?: Record<string, number>;
    } | undefined)?.update;
    return {
      ...current,
      ...data,
      financials: allocation ? { ...financials, ...allocation } : financials,
    };
  });
  const auditCreate = vi.fn<(input: AuditCreateInput) => Promise<object>>(async () => {
    if (options.auditFails) throw new Error("audit unavailable");
    return {};
  });
  collaborators.guard.mockImplementation(async () =>
    options.workflowBlocked
      ? { allowed: false, reason: "workflow already started" }
      : { allowed: true, reconcileAssignedWorkflow: true }
  );
  collaborators.readOwner.mockResolvedValue(
    options.tripOwned
      ? { tripId: "trip_1", tripNumber: "TRIP-000001", status: "Planning" }
      : null
  );
  return {
    $queryRaw: vi.fn<(query: unknown) => Promise<Array<{
      id: string;
      truckId: string;
      trailerId: string;
    }>>>(async () => [{
      id: driver.id,
      truckId: driver.truckId,
      trailerId: driver.trailerId,
    }]),
    load: {
      findMany: vi.fn(async () => [{
        id: current.id,
        loadNumber: current.loadNumber,
        orderId: null,
        driverId: current.driverId,
      }]),
      findFirst: vi.fn(async () => lockedCurrent),
      update,
    },
    driver: {
      findMany: vi.fn(async () => [{
        id: driver.id,
        name: driver.name,
        status: options.driverStatus ?? "Active",
      }]),
      findFirst: vi.fn(async () => options.driverDisappeared ? null : driver),
    },
    codCollection: { findFirst: vi.fn(async () => options.collectionReported ? { loadId: current.id } : null) },
    vehicleMovement: { findFirst: vi.fn(async () => null) },
    settlementLine: { count: vi.fn(async () => options.settlementLines ?? 0) },
    tripLoad: { count: vi.fn(async () => options.settledTripMemberships ?? 0) },
    auditLog: { create: auditCreate },
    _update: update,
    _auditCreate: auditCreate,
  };
}

function run(tx = currentTx) {
  return assignLoadDriverTx({
    tx: tx as never,
    actor,
    loadRef: "L-1",
    driverName: "New Driver",
    route: "telegram /assign",
  });
}

function sqlText(value: unknown): string {
  if (value && typeof value === "object" && "strings" in value) {
    return (value as { strings: readonly string[] }).strings.join("?");
  }
  return String(value);
}

beforeEach(() => {
  vi.clearAllMocks();
  currentTx = txFixture();
});

describe("governed load driver assignment", () => {
  it.each(["COP", "COD"] as const)("preserves %s collection authority when Telegram requests reassignment", async (paymentMethod) => {
    const tx = txFixture({ paymentMethod, collectionReported: true });
    await expect(run(tx)).resolves.toMatchObject({ ok: false, code: "COLLECTION_LOCKED" });
    expect(tx.codCollection.findFirst).toHaveBeenCalled();
    expect(tx._update).not.toHaveBeenCalled();
    expect(collaborators.reconcile).not.toHaveBeenCalled();
  });
  it("still permits a Pending COP assignment before any report or work", async () => {
    await expect(run(txFixture({ paymentMethod: "COP" }))).resolves.toMatchObject({ ok: true });
  });
  it("copies driver equipment, re-derives cents, reconciles workflow, and receipts atomically", async () => {
    const result = await run();
    expect(result).toMatchObject({ ok: true, previousDriverId: "driver_old" });
    expect(currentTx._update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        driverId: "driver_new",
        driverAssigned: "New Driver",
        truckId: "truck_new",
        trailerId: "trailer_new",
        financials: {
          update: { grossRate: 100_000, driverPay: 80_000, netProfit: 20_000 },
        },
      }),
    }));
    expect(collaborators.reconcile).toHaveBeenCalled();
    expect(collaborators.sync).toHaveBeenCalledWith(currentTx, "org_1", "load_1");
    expect(sqlText(currentTx.$queryRaw.mock.calls[0][0])).toContain('FROM public."Driver"');
    expect(sqlText(currentTx.$queryRaw.mock.calls[1][0])).toContain('FROM "Load"');
    const audit = currentTx._auditCreate.mock.calls[0]?.[0];
    expect(audit).toBeDefined();
    if (!audit) throw new Error("Expected the assignment audit receipt");
    expect(audit.data).toMatchObject({
      action: "load.assign.telegram",
      userId: "system:telegram:555",
    });
    expect(JSON.parse(audit.data.changes)).toMatchObject({
      before: { driverId: "driver_old", truckId: "truck_old", driverPay: 60_000 },
      after: { driverId: "driver_new", truckId: "truck_new", driverPay: 80_000 },
    });
  });

  it("rejects an inactive driver before taking mutation locks", async () => {
    currentTx = txFixture({ driverStatus: "Inactive" });
    await expect(run()).resolves.toMatchObject({ ok: false, code: "DRIVER_INACTIVE" });
    expect(currentTx.$queryRaw).not.toHaveBeenCalled();
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("re-checks driver liveness after its row lock", async () => {
    currentTx = txFixture({ driverDisappeared: true });
    await expect(run()).resolves.toMatchObject({ ok: false, code: "DRIVER_INACTIVE" });
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("refuses a Trip-owned load before direct-assignment row locks", async () => {
    currentTx = txFixture({ tripOwned: true });
    await expect(run()).resolves.toMatchObject({ ok: false, code: "LOAD_TRIP_OWNED" });
    expect(collaborators.lockOwner).toHaveBeenCalledWith(currentTx, "org_1", "load_1");
    expect(currentTx.$queryRaw).not.toHaveBeenCalled();
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it("aborts when another writer changes the discovered assignment before the Load lock", async () => {
    currentTx = txFixture({ assignmentChanged: true });
    await expect(run()).resolves.toMatchObject({ ok: false, code: "ASSIGNMENT_CHANGED" });
    expect(currentTx._update).not.toHaveBeenCalled();
  });

  it.each([
    ["started workflow", { workflowBlocked: true }, "WORKFLOW_STARTED"],
    ["settled payroll", { settledId: "settlement_1" }, "SETTLED_LOAD"],
    ["settled Trip payroll", { settledTripMemberships: 1 }, "SETTLED_LOAD"],
    ["shared order", { orderLoadCount: 2 }, "SHARED_ORDER"],
  ] as const)("rejects %s without writing the load", async (_name, options, code) => {
    currentTx = txFixture(options);
    await expect(run()).resolves.toMatchObject({ ok: false, code });
    expect(currentTx._update).not.toHaveBeenCalled();
    expect(currentTx._auditCreate).not.toHaveBeenCalled();
  });

  it("fails closed when the critical audit receipt cannot be written", async () => {
    currentTx = txFixture({ auditFails: true });
    await expect(run()).rejects.toBeInstanceOf(CriticalAuditError);
  });

  it("schedules notification only after the transaction returns success", async () => {
    const result = await assignLoadDriver({
      actor,
      loadRef: "L-1",
      driverName: "New Driver",
      route: "telegram /assign",
    });
    expect(result.ok).toBe(true);
    expect(collaborators.notify).toHaveBeenCalledWith(expect.objectContaining({
      orgId: "org_1",
      previousDriverId: "driver_old",
      load: expect.objectContaining({ driverId: "driver_new" }),
    }));
  });
});
