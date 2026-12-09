import { beforeEach, describe, expect, it, vi } from "vitest";

const logAction = vi.fn();
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));
vi.mock("@/lib/advisory-lock", () => ({
  takeAdvisoryXactLock: vi.fn().mockResolvedValue(undefined),
}));

import {
  operationsExceptionCreateSchema,
  operationsExceptionUpdateSchema,
} from "./operations-contract";
import {
  createOperationsException,
  updateOperationsException,
} from "./operations-state";
import type { MobileContext } from "./context";

const NOW = new Date("2026-08-14T12:00:00.000Z");

const driver = {
  userId: "user-driver",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
} as unknown as MobileContext;

const dispatcher = {
  userId: "user-dispatch",
  email: "dispatch@example.com",
  orgId: "org-1",
  role: "dispatcher",
  driverId: null,
} as unknown as MobileContext;

const missingReport = {
  requestId: "req-vehicle-missing-1",
  loadId: "load-1",
  vehicleId: "vehicle-3",
  code: "VehicleMissing" as const,
  summary: "Not at this facility",
};

function makeTx(options: {
  load?: unknown;
  assignedVehicle?: unknown;
  replay?: unknown;
  existing?: unknown;
  openReport?: unknown;
} = {}) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "exception-1" }]),
    load: {
      findFirst: vi
        .fn()
        .mockResolvedValue(
          options.load === undefined
            ? { id: "load-1", driverId: "driver-1" }
            : options.load
        ),
      update: vi.fn().mockResolvedValue({}),
    },
    vehicle: {
      findFirst: vi
        .fn()
        .mockResolvedValue(
          options.assignedVehicle === undefined
            ? {
                id: "vehicle-3",
                rawVin: "5TDZA23C13S062145",
                normalizedVin: "5TDZA23C13S062145",
                vehicleInfo: "2003 Toyota Sequoia",
              }
            : options.assignedVehicle
        ),
    },
    loadException: {
      // The create path calls findFirst twice — once for the "already reported
      // this car" check, once for the requestId replay — and they must not
      // answer each other's question.
      findFirst: vi
        .fn()
        .mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
          where.clientMutationId !== undefined
            ? (options.replay ?? null)
            : where.vehicleId !== undefined
              ? (options.openReport ?? null)
              : (options.existing ?? null)
        ),
      create: vi.fn().mockResolvedValue({ id: "exception-1" }),
      update: vi
        .fn()
        .mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "exception-1",
          status: (data.status as string) ?? "Acknowledged",
        })),
    },
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a driver reporting a vehicle that is not there", () => {
  it("accepts the vehicle-scoped shape and rejects a mixed one", () => {
    expect(operationsExceptionCreateSchema.safeParse(missingReport).success).toBe(true);
    // Neither member accepts the other's keys, so severity can never be smuggled
    // alongside a code.
    expect(
      operationsExceptionCreateSchema.safeParse({
        ...missingReport,
        severity: "Low",
      }).success
    ).toBe(false);
    expect(
      operationsExceptionCreateSchema.safeParse({
        ...missingReport,
        code: "VehicleOnFire",
      }).success
    ).toBe(false);
  });

  it("derives category and severity from the code instead of trusting the client", async () => {
    const tx = makeTx();
    const result = await createOperationsException(driver, missingReport, {}, tx, NOW);

    expect(result).toEqual({ ok: true, exceptionId: "exception-1", replayed: false });
    const created = (tx as unknown as {
      loadException: { create: ReturnType<typeof vi.fn> };
    }).loadException.create.mock.calls[0][0];
    expect(created.data).toEqual(
      expect.objectContaining({
        category: "Vehicle",
        severity: "High",
        vehicleId: "vehicle-3",
        code: "VehicleMissing",
      })
    );
  });

  it("refuses a vehicle that is not an active assignment on this load", async () => {
    const tx = makeTx({ assignedVehicle: null });
    const result = await createOperationsException(driver, missingReport, {}, tx, NOW);

    expect(result).toEqual({ ok: false, reason: "vehicle_not_on_load" });
  });

  it("treats a replay pointed at a different vehicle as a collision", async () => {
    const tx = makeTx({
      replay: {
        id: "exception-1",
        loadId: "load-1",
        category: "Vehicle",
        severity: "High",
        summary: "Not at this facility",
        vehicleId: "vehicle-2",
        code: "VehicleMissing",
      },
    });
    const result = await createOperationsException(driver, missingReport, {}, tx, NOW);

    expect(result).toEqual({ ok: false, reason: "idempotency_collision" });
  });

  it("replays the identical report without creating a second row", async () => {
    const tx = makeTx({
      replay: {
        id: "exception-1",
        loadId: "load-1",
        category: "Vehicle",
        severity: "High",
        summary: "Not at this facility",
        vehicleId: "vehicle-3",
        code: "VehicleMissing",
      },
    });
    const result = await createOperationsException(driver, missingReport, {}, tx, NOW);

    expect(result).toEqual({ ok: true, exceptionId: "exception-1", replayed: true });
    expect(
      (tx as unknown as { loadException: { create: ReturnType<typeof vi.fn> } })
        .loadException.create
    ).not.toHaveBeenCalled();
  });
});

describe("only the office may release the evidence gate", () => {
  const waive = { exceptionId: "exception-1", action: "waive" as const, reason: "Customer will collect it" };

  it("requires a reason on the command itself", () => {
    expect(operationsExceptionUpdateSchema.safeParse(waive).success).toBe(true);
    expect(
      operationsExceptionUpdateSchema.safeParse({
        exceptionId: "exception-1",
        action: "waive",
      }).success
    ).toBe(false);
  });

  it("refuses a driver outright", async () => {
    const tx = makeTx();
    const result = await updateOperationsException(driver, waive, {}, tx, NOW);

    expect(result).toEqual({ ok: false, reason: "forbidden" });
  });

  it("records the actor, the reason and the moment when dispatch waives", async () => {
    const tx = makeTx({
      existing: {
        id: "exception-1",
        loadId: "load-1",
        category: "Vehicle",
        status: "Open",
        vehicleId: "vehicle-3",
        code: "VehicleMissing",
        waivedAt: null,
      },
    });
    const result = await updateOperationsException(dispatcher, waive, {}, tx, NOW);

    expect(result.ok).toBe(true);
    const update = (tx as unknown as {
      loadException: { update: ReturnType<typeof vi.fn> };
    }).loadException.update.mock.calls[0][0];
    expect(update.data).toEqual(
      expect.objectContaining({
        waivedAt: NOW,
        waivedByUserId: "user-dispatch",
        waiveReason: "Customer will collect it",
        // Waiving acknowledges the report but never resolves it: the vehicle is
        // still unaccounted for as freight.
        status: "Acknowledged",
      })
    );
    expect(logAction).toHaveBeenCalledWith(
      dispatcher,
      expect.objectContaining({ action: "load.exception.waive" }),
      tx
    );
  });

  it("refuses to waive a load-level exception, which releases nothing", async () => {
    const tx = makeTx({
      existing: {
        id: "exception-1",
        loadId: "load-1",
        category: "Delay",
        status: "Open",
        vehicleId: null,
        code: null,
        waivedAt: null,
      },
    });
    const result = await updateOperationsException(dispatcher, waive, {}, tx, NOW);

    expect(result).toEqual({ ok: false, reason: "not_waivable" });
  });

  it("is idempotent: a second waive changes nothing", async () => {
    const tx = makeTx({
      existing: {
        id: "exception-1",
        loadId: "load-1",
        category: "Vehicle",
        status: "Acknowledged",
        vehicleId: "vehicle-3",
        code: "VehicleMissing",
        waivedAt: new Date("2026-08-14T09:00:00.000Z"),
      },
    });
    const result = await updateOperationsException(dispatcher, waive, {}, tx, NOW);

    expect(result).toEqual({
      ok: true,
      exceptionId: "exception-1",
      status: "Acknowledged",
      replayed: true,
    });
    expect(
      (tx as unknown as { loadException: { update: ReturnType<typeof vi.fn> } })
        .loadException.update
    ).not.toHaveBeenCalled();
  });
});

describe("a release is bound to the car, not the row", () => {
  it("snapshots the vehicle's identity when the report is filed", async () => {
    const tx = makeTx();
    await createOperationsException(driver, missingReport, {}, tx, NOW);

    const created = (tx as unknown as {
      loadException: { create: ReturnType<typeof vi.fn> };
    }).loadException.create.mock.calls[0][0];
    expect(created.data).toEqual(
      expect.objectContaining({
        vehicleVin: "5TDZA23C13S062145",
        vehicleLabel: "2003 Toyota Sequoia",
      })
    );
  });

  it("returns the existing report instead of filing the same car twice", async () => {
    // requestId is minted fresh on every attempt, so it cannot dedupe the
    // re-tap a lost response invites.
    const tx = makeTx({ openReport: { id: "exception-earlier" } });
    const result = await createOperationsException(driver, missingReport, {}, tx, NOW);

    expect(result).toEqual({
      ok: true,
      exceptionId: "exception-earlier",
      replayed: true,
    });
    expect(
      (tx as unknown as { loadException: { create: ReturnType<typeof vi.fn> } })
        .loadException.create
    ).not.toHaveBeenCalled();
  });
});

describe("a release can be taken back when the car turns up", () => {
  const restore = {
    exceptionId: "exception-1",
    action: "restore" as const,
    reason: "Vehicle located",
  };

  it("requires a reason, like the release did", () => {
    expect(operationsExceptionUpdateSchema.safeParse(restore).success).toBe(true);
    expect(
      operationsExceptionUpdateSchema.safeParse({
        exceptionId: "exception-1",
        action: "restore",
      }).success
    ).toBe(false);
  });

  it("refuses a driver, exactly as the release does", async () => {
    const tx = makeTx();
    expect(await updateOperationsException(driver, restore, {}, tx, NOW)).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });

  it("clears the authorization so the load owes the evidence again", async () => {
    const tx = makeTx({
      existing: {
        id: "exception-1",
        loadId: "load-1",
        category: "Vehicle",
        status: "Acknowledged",
        vehicleId: "vehicle-3",
        code: "VehicleMissing",
        waivedAt: new Date("2026-08-14T09:00:00.000Z"),
      },
    });
    const result = await updateOperationsException(dispatcher, restore, {}, tx, NOW);

    expect(result.ok).toBe(true);
    const update = (tx as unknown as {
      loadException: { update: ReturnType<typeof vi.fn> };
    }).loadException.update.mock.calls[0][0];
    expect(update.data).toEqual({
      waivedAt: null,
      waivedByUserId: null,
      waiveReason: null,
    });
    expect(logAction).toHaveBeenCalledWith(
      dispatcher,
      expect.objectContaining({ action: "load.exception.restore" }),
      tx
    );
  });

  it("is idempotent on an exception that was never released", async () => {
    const tx = makeTx({
      existing: {
        id: "exception-1",
        loadId: "load-1",
        category: "Vehicle",
        status: "Open",
        vehicleId: "vehicle-3",
        code: "VehicleMissing",
        waivedAt: null,
      },
    });
    const result = await updateOperationsException(dispatcher, restore, {}, tx, NOW);

    expect(result).toEqual({
      ok: true,
      exceptionId: "exception-1",
      status: "Open",
      replayed: true,
    });
  });
});
