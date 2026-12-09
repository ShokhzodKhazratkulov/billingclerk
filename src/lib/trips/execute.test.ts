import { beforeEach, describe, expect, it, vi } from "vitest";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import { DEFAULT_PTI_POLICY, type PtiPolicy } from "@/lib/pti-policy-contract";
import { PTI_SETTING_KEYS } from "@/lib/pti-settings-contract";
import { parsePtiOperationContext, type PtiOperationContext } from "@/lib/pti-operation-context";

const mocks = vi.hoisted(() => ({
  beginTripCommand: vi.fn(),
  claimTripVersion: vi.fn(),
  lockLoadDriverRowsTx: vi.fn(),
  lockOrdersThenLoadsTx: vi.fn(),
  logActionCritical: vi.fn(),
  storeTripCommand: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: mocks.logActionCritical,
}));
vi.mock("@/lib/p6/load-update-guard", () => ({
  lockLoadDriverRowsTx: mocks.lockLoadDriverRowsTx,
  lockOrdersThenLoadsTx: mocks.lockOrdersThenLoadsTx,
}));
vi.mock("./command-store", () => ({
  beginTripCommand: mocks.beginTripCommand,
  idempotencyCollision: () => ({
    ok: false,
    code: "idempotency_collision",
    message: "collision",
  }),
  storeTripCommand: mocks.storeTripCommand,
}));
vi.mock("./write-core", () => ({
  claimTripVersion: mocks.claimTripVersion,
  receiptForStatus: (
    trip: { id: string; tripNumber: string },
    version: number,
    status: string,
    effect: string,
    subjectId?: string
  ) => ({
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    version,
    status,
    effect,
    ...(subjectId ? { subjectId } : {}),
  }),
  staleAfterClaim: (currentVersion: number) => ({
    ok: false,
    code: "stale_version",
    message: "stale",
    currentVersion,
  }),
}));

import { executeTripCommand } from "./execute";

const actor = {
  userId: "driver-user",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver" as const,
  driverId: "driver-1",
};
const signedAt = new Date("2026-08-23T12:00:00.000Z");

function evidence(
  vehicleId: string,
  scopeKind: "Trip" | "Direct" = "Trip"
) {
  const second = vehicleId === "vehicle-2";
  const baseScope = {
    driverId: "driver-1",
    loadId: "load-1",
    vehicleId,
  };
  return {
    vehicleId,
    pickupSignedAt: signedAt,
    deliverySignedAt: signedAt,
    pickupExecutionScope:
      scopeKind === "Trip"
        ? {
            kind: "Trip",
            ...baseScope,
            tripId: "trip-1",
            stopId: second ? "future-pickup-stop" : "pickup-stop",
            movementId: second ? "movement-2" : "movement-1",
          }
        : { kind: "Direct", ...baseScope },
    deliveryExecutionScope:
      scopeKind === "Trip"
        ? {
            kind: "Trip",
            ...baseScope,
            tripId: "trip-1",
            stopId: second ? "future-delivery-stop" : "delivery-stop",
            movementId: second ? "movement-2" : "movement-1",
          }
        : { kind: "Direct", ...baseScope },
    photos: PHOTO_ANGLES.flatMap((angle) => [
      { phase: "Pickup", angle },
      { phase: "Delivery", angle },
    ]),
  };
}

function manifestVehicle(id: string) {
  return {
    id,
    rawVin: null,
    normalizedVin: null,
    vehicleInfo: `Vehicle ${id}`,
  };
}

function childLoad(options: {
  status?: "Pending" | "InTransit";
  vehicleIds?: string[];
  inspectedVehicleIds?: string[];
  paymentMethod?: "BILL" | "COD";
  codResolved?: boolean;
} = {}) {
  const vehicleIds = options.vehicleIds ?? ["vehicle-1", "vehicle-2"];
  return {
    id: "load-1",
    status: options.status ?? "Pending",
    driverId: "driver-1",
    paymentTerms: null,
    paymentMethod: options.paymentMethod ?? "BILL",
    deliveryDate: null,
    financials: null,
    codCollection: options.codResolved
      ? {
          id: "cod-1",
          driverId: "driver-1",
          collectionStage: "Delivery",
          amountCents: 100_00,
          outcome: "collected",
          tripId: "trip-1",
          stopId: "delivery-stop",
          movementId: "movement-1",
        }
      : null,
    assignedVehicles: vehicleIds.map(manifestVehicle),
    inspections: (options.inspectedVehicleIds ?? ["vehicle-1"]).map(
      (vehicleId) => evidence(vehicleId)
    ),
    operationsExceptions: [],
  };
}

function executionTrip(options: {
  load?: ReturnType<typeof childLoad>;
  firstStatus?: "Planned" | "PickedUp";
  secondStatus?: "Planned" | "PickedUp" | "Delivered";
  includeSecond?: boolean;
  rig?: { truckId: string | null; trailerId: string | null };
  contexts?: Record<string, PtiOperationContext>;
} = {}) {
  const movements = [
    {
      id: "movement-1",
      loadId: "load-1",
      vehicleId: "vehicle-1",
      pickupStopId: "pickup-stop",
      deliveryStopId: "delivery-stop",
      status: options.firstStatus ?? "Planned",
    },
    ...(options.includeSecond === false
      ? []
      : [
          {
            id: "movement-2",
            loadId: "load-1",
            vehicleId: "vehicle-2",
            pickupStopId: "future-pickup-stop",
            deliveryStopId: "future-delivery-stop",
            status: options.secondStatus ?? "Planned",
          },
        ]),
  ];
  return {
    id: "trip-1",
    tripNumber: "TRIP-1",
    status: "InProgress",
    version: 7,
    driverId: "driver-1",
    truckId: options.rig?.truckId ?? null,
    trailerId: options.rig?.trailerId ?? null,
    driverAcknowledgedAt: signedAt,
    actualStartAt: signedAt,
    actualEndAt: null,
    allDeliveredAt: null,
    stops: [
      { id: "pickup-stop", status: "Arrived", actualArrivalAt: signedAt, actualDepartureAt: null },
      { id: "delivery-stop", status: "Arrived", actualArrivalAt: signedAt, actualDepartureAt: null },
      { id: "future-pickup-stop", status: "Planned", actualArrivalAt: null, actualDepartureAt: null },
      { id: "future-delivery-stop", status: "Planned", actualArrivalAt: null, actualDepartureAt: null },
    ].map((stop) => ({ ...stop, actualDepartureAt: stop.actualDepartureAt as Date | null,
      ptiOperationContext: options.contexts?.[stop.id] ?? null as PtiOperationContext | null })),
    movements,
    tripLoads: [{ loadId: "load-1", load: options.load ?? childLoad() }],
  };
}

function transactionFor(trip: ReturnType<typeof executionTrip>, policy?: PtiPolicy) {
  function stopProjection(id: string) {
    const stop = trip.stops.find(row => row.id === id);
    return stop ? { ...stop, name: stop.id, tripId: trip.id,
      trip: { driverId: trip.driverId, truckId: trip.truckId, trailerId: trip.trailerId },
      pickupMovements: trip.movements.filter(row => row.pickupStopId === id).map(row => ({ pickedUpAt: row.status === "Planned" ? null : signedAt })) } : null;
  }
  function saveStop(where: { id: string }, data: { ptiOperationContext?: unknown; status?: string; actualArrivalAt?: Date; actualDepartureAt?: Date }) {
    const stop = trip.stops.find(row => row.id === where.id);
    if (!stop) return { count: 0 };
    if (data.ptiOperationContext !== undefined) stop.ptiOperationContext = parsePtiOperationContext(data.ptiOperationContext);
    if (data.status) stop.status = data.status;
    if (data.actualArrivalAt) stop.actualArrivalAt = data.actualArrivalAt;
    if (data.actualDepartureAt) stop.actualDepartureAt = data.actualDepartureAt;
    return { count: 1 };
  }
  return {
    trip: {
      findFirst: vi.fn(async () => trip),
      findMany: vi.fn(async () => trip.truckId ? [{ ...trip, truck: { unitNumber: trip.truckId },
        trailer: trip.trailerId ? { unitNumber: trip.trailerId, trailerType: null } : null }] : []),
    },
    vehicleMovement: {
      findFirst: vi.fn(async () => ({
        loadId: "load-1",
        tripLoad: { load: { orderId: "order-1" } },
      })),
      updateMany: vi.fn<(input: { where: { id: string }; data: { status: string; pickedUpAt?: Date; deliveredAt?: Date } }) => Promise<{ count: number }>>().mockResolvedValue({ count: 1 }),
    },
    load: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      count: vi.fn(async () => 0),
    },
    driver: { findFirst: vi.fn(async () => ({ truckId: null, trailerId: null })), updateMany: vi.fn(async () => ({ count: 1 })) },
    loadWorkflow: { findMany: vi.fn(async () => []) },
    truck: { findFirst: vi.fn(async () => trip.truckId ? { id: trip.truckId } : null) },
    trailer: { findFirst: vi.fn(async () => trip.trailerId ? { id: trip.trailerId } : null) },
    ptiInspection: { findFirst: vi.fn(async () => null) },
    ptiPolicyException: { findUnique: vi.fn(async () => null) },
    ptiDefect: { findFirst: vi.fn(async () => null) },
    tripStop: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) => stopProjection(where.id)),
      findMany: vi.fn(async ({ where }: { where: { id?: { gt: string } } }) => trip.stops
        .filter(stop => stop.ptiOperationContext && (!where.id || stop.id > where.id.gt)).map(stop => stopProjection(stop.id)!)),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { ptiOperationContext?: unknown } }) => saveStop(where, data)),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { ptiOperationContext?: unknown; status?: string; actualArrivalAt?: Date; actualDepartureAt?: Date } }) => saveStop(where, data)),
    },
    financials: { update: vi.fn() },
    $queryRaw: vi.fn(async () => [{ set_config: "on" }]),
    $executeRaw: vi.fn(async () => 1),
    orgConfig: { findMany: vi.fn(async () => policy ? [{ key: PTI_SETTING_KEYS.policy, value: JSON.stringify(policy) }] : []) },
  };
}

function movementInput(command: "pickup_movement" | "deliver_movement") {
  return {
    requestId: `request-${command}`,
    expectedVersion: 7,
    command,
    movementId: "movement-1",
  } as const;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.beginTripCommand.mockResolvedValue({ kind: "fresh", payloadHash: "hash-1" });
  mocks.claimTripVersion.mockResolvedValue(8);
  mocks.storeTripCommand.mockResolvedValue(undefined);
  mocks.logActionCritical.mockResolvedValue(undefined);
  mocks.lockLoadDriverRowsTx.mockResolvedValue(undefined);
  mocks.lockOrdersThenLoadsTx.mockResolvedValue(undefined);
});

describe("executeTripCommand — custody proof", () => {
  it("persists a stop arrival snapshot with its actual rig and required policy", async () => {
    const trip = executionTrip({ rig: { truckId: "truck-1", trailerId: "trailer-1" } });
    const tx = transactionFor(trip, { ...DEFAULT_PTI_POLICY, requirement: "required", beforeLoading: true, afterUnloading: true,
      effectiveDate: "2026-01-01", version: 7 });
    expect(await executeTripCommand(tx as never, actor, trip.id, {
      command: "arrive_stop", stopId: "future-pickup-stop", expectedVersion: 7, requestId: "arrival-snapshot",
    })).toMatchObject({ ok: true });
    const stop = trip.stops.find(row => row.id === "future-pickup-stop")!;
    expect(stop.ptiOperationContext).toEqual({ version: 1, beforeLoading: {
      driverId: actor.driverId, truckId: "truck-1", trailerId: "trailer-1", eventAt: stop.actualArrivalAt!.toISOString(),
      policyVersion: 7, required: true, timeZone: "UTC",
    } });
  });

  it("captures unloading only after the last movement at a stop and keeps that stop's original rig", async () => {
    const original: PtiOperationContext = { version: 1, beforeLoading: {
      driverId: actor.driverId, truckId: "old-truck", trailerId: "old-trailer", eventAt: signedAt.toISOString(),
      policyVersion: 5, required: true, timeZone: "UTC",
    } };
    for (const secondStatus of ["PickedUp", "Delivered"] as const) {
      const load = childLoad({ status: "InTransit", inspectedVehicleIds: ["vehicle-1", "vehicle-2"] });
      const secondScope = load.inspections[1].deliveryExecutionScope;
      if (!("stopId" in secondScope)) throw new Error("Expected Trip evidence in this fixture");
      secondScope.stopId = "delivery-stop";
      const trip = executionTrip({ load, firstStatus: "PickedUp", secondStatus, contexts: { "delivery-stop": original },
        rig: { truckId: "new-truck", trailerId: null } });
      trip.movements[1].deliveryStopId = "delivery-stop";
      const tx = transactionFor(trip, { ...DEFAULT_PTI_POLICY, requirement: "required", afterUnloading: true,
        effectiveDate: "2026-01-01", version: 7 });
      expect(await executeTripCommand(tx as never, actor, trip.id, movementInput("deliver_movement"))).toMatchObject({ ok: true });
      const saved = trip.stops.find(row => row.id === "delivery-stop")!.ptiOperationContext;
      if (secondStatus === "PickedUp") {
        expect(saved).toEqual(original);
        expect(tx.tripStop.update).not.toHaveBeenCalled();
      } else {
        expect(saved).toMatchObject({ beforeLoading: original.beforeLoading, afterUnloading: {
          driverId: actor.driverId, truckId: "old-truck", trailerId: "old-trailer", policyVersion: 7, required: true,
        } });
        expect(saved?.afterUnloading?.eventAt).toBe(tx.vehicleMovement.updateMany.mock.calls[0][0].data.deliveredAt?.toISOString());
      }
    }
  });

  it("does not create unloading debt for legacy Trip stops without an arrival snapshot", async () => {
    const trip = executionTrip({ load: childLoad({ status: "InTransit", vehicleIds: ["vehicle-1"] }),
      firstStatus: "PickedUp", includeSecond: false });
    const tx = transactionFor(trip, { ...DEFAULT_PTI_POLICY, requirement: "required", afterUnloading: true, effectiveDate: "2026-01-01" });
    expect(await executeTripCommand(tx as never, actor, trip.id, movementInput("deliver_movement"))).toMatchObject({ ok: true });
    expect(trip.stops.find(row => row.id === "delivery-stop")!.ptiOperationContext).toEqual({ version: 1 });
  });

  it("picks up one proved movement without requiring a future stop's vehicle", async () => {
    const tx = transactionFor(executionTrip());

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("pickup_movement")
    );

    expect(result).toMatchObject({
      ok: true,
      receipt: { effect: "movement_picked_up", subjectId: "movement-1" },
    });
    expect(tx.vehicleMovement.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.claimTripVersion).toHaveBeenCalledTimes(1);
  });

  it("refuses a movement when its exact vehicle has no inspection evidence", async () => {
    const trip = executionTrip();
    trip.movements[0].vehicleId = "vehicle-2";
    const tx = transactionFor(trip);

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("pickup_movement")
    );

    expect(result).toMatchObject({
      ok: false,
      code: "trip_custody_blocked",
      details: {
        phase: "Pickup",
        movementId: "movement-1",
        vehicleId: "vehicle-2",
        reason: "inspection_missing",
      },
    });
    expect(mocks.claimTripVersion).not.toHaveBeenCalled();
    expect(tx.vehicleMovement.updateMany).not.toHaveBeenCalled();
  });

  it("never lets a generic Direct signature authorize Trip custody", async () => {
    const load = childLoad();
    load.inspections = [evidence("vehicle-1", "Direct")];
    const tx = transactionFor(executionTrip({ load }));

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("pickup_movement")
    );

    expect(result).toMatchObject({
      ok: false,
      code: "trip_custody_blocked",
      details: {
        reason: "inspection_scope_mismatch",
        phase: "Pickup",
      },
    });
    expect(mocks.claimTripVersion).not.toHaveBeenCalled();
  });

  it("delivers one proved movement without applying the whole-load gate too early", async () => {
    const tx = transactionFor(
      executionTrip({
        load: childLoad({
          status: "InTransit",
          paymentMethod: "COD",
          codResolved: false,
        }),
        firstStatus: "PickedUp",
        secondStatus: "PickedUp",
      })
    );

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("deliver_movement")
    );

    expect(result).toMatchObject({
      ok: true,
      receipt: { effect: "movement_delivered", subjectId: "movement-1" },
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("rechecks the entire active manifest before the final load movement", async () => {
    const tx = transactionFor(
      executionTrip({
        load: childLoad({ status: "InTransit" }),
        firstStatus: "PickedUp",
        secondStatus: "Delivered",
      })
    );

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("deliver_movement")
    );

    expect(result).toMatchObject({
      ok: false,
      code: "trip_custody_blocked",
      details: { reason: "inspection_missing", phase: "Delivery" },
    });
    expect(mocks.claimTripVersion).not.toHaveBeenCalled();
  });

  it("refuses unresolved COD before claiming the final movement version", async () => {
    const tx = transactionFor(
      executionTrip({
        load: childLoad({
          status: "InTransit",
          vehicleIds: ["vehicle-1"],
          inspectedVehicleIds: ["vehicle-1"],
          paymentMethod: "COD",
          codResolved: false,
        }),
        firstStatus: "PickedUp",
        includeSecond: false,
      })
    );

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("deliver_movement")
    );

    expect(result).toMatchObject({
      ok: false,
      code: "trip_custody_blocked",
      details: { reason: "cod_unresolved", phase: "Delivery" },
    });
    expect(mocks.claimTripVersion).not.toHaveBeenCalled();
    expect(tx.vehicleMovement.updateMany).not.toHaveBeenCalled();
  });

  it("closes a two-VIN COD load after the first VIN delivered and final scoped report", async () => {
    const tx = transactionFor(
      executionTrip({
        load: childLoad({
          status: "InTransit",
          inspectedVehicleIds: ["vehicle-1", "vehicle-2"],
          paymentMethod: "COD",
          codResolved: true,
        }),
        firstStatus: "PickedUp",
        secondStatus: "Delivered",
      })
    );

    const result = await executeTripCommand(
      tx as never,
      actor,
      "trip-1",
      movementInput("deliver_movement")
    );

    expect(result).toMatchObject({
      ok: true,
      receipt: { effect: "all_delivered", subjectId: "movement-1" },
    });
    expect(tx.vehicleMovement.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.load.updateMany).toHaveBeenCalledTimes(1);
  });
});
