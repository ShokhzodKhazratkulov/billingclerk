import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const takeAdvisoryXactLock = vi.fn();
const lockLoadDriverRowsTx = vi.fn();
const lockOrdersThenLoadsTx = vi.fn();
const requireTripWritesEnabledTx = vi.fn();

vi.mock("@/lib/advisory-lock", () => ({
  takeAdvisoryXactLock: (...args: unknown[]) =>
    takeAdvisoryXactLock(...args),
}));
vi.mock("@/lib/p6/load-update-guard", () => ({
  lockLoadDriverRowsTx: (...args: unknown[]) =>
    lockLoadDriverRowsTx(...args),
  lockOrdersThenLoadsTx: (...args: unknown[]) =>
    lockOrdersThenLoadsTx(...args),
}));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: (...args: unknown[]) =>
    requireTripWritesEnabledTx(...args),
}));

import { authorizeInspectionExecutionScope } from "./inspection-execution-authority";

const identity = {
  id: "inspection-1",
  loadId: "load-1",
  orderId: "order-1",
  vehicleId: "vehicle-1",
};
const directScope = {
  kind: "Direct" as const,
  driverId: "driver-1",
  loadId: "load-1",
  vehicleId: "vehicle-1",
};
const tripScope = {
  kind: "Trip" as const,
  driverId: "driver-1",
  loadId: "load-1",
  vehicleId: "vehicle-1",
  tripId: "trip-1",
  stopId: "pickup-stop",
  movementId: "movement-1",
};

function txFixture(input: {
  driverId?: string | null;
  tripLoads?: Array<{ tripId: string }>;
  movement?: null | {
    tripDriverId?: string;
    tripStatus?: string;
    movementStatus?: string;
    pickupStopId?: string;
    pickupStopStatus?: string;
    removedAt?: Date | null;
  };
  inspectionStatus?: string;
  pickupClientMutationId?: string | null;
  pickupExecutionScope?: unknown;
} = {}) {
  const movementDefaults = {
        tripDriverId: "driver-1",
        tripStatus: "InProgress",
        movementStatus: "Planned",
        pickupStopId: "pickup-stop",
        pickupStopStatus: "Arrived",
        removedAt: null,
      };
  const movement = input.movement === undefined
    ? movementDefaults
    : input.movement === null
      ? null
      : { ...movementDefaults, ...input.movement };
  return {
    loadInspection: {
      findFirst: vi.fn(async () => ({
        loadId: "load-1",
        orderId: "order-1",
        vehicleId: "vehicle-1",
        status: input.inspectionStatus ?? "Draft",
        pickupClientMutationId: input.pickupClientMutationId ?? null,
        deliveryClientMutationId: null,
        pickupExecutionScope: input.pickupExecutionScope ?? null,
        deliveryExecutionScope: null,
      })),
    },
    load: {
      findFirst: vi.fn(async () => ({
        orderId: "order-1",
        driverId: input.driverId === undefined ? "driver-1" : input.driverId,
        status: "Pending",
        driverWorkflow: { state: "VinVerified" },
        assignedVehicles: [{ id: "vehicle-1" }],
        tripLoads: input.tripLoads ?? [],
      })),
    },
    vehicleMovement: {
      findFirst: vi.fn(async () =>
        movement
          ? {
              status: movement.movementStatus,
              pickupStopId: movement.pickupStopId,
              deliveryStopId: "delivery-stop",
              trip: {
                driverId: movement.tripDriverId,
                status: movement.tripStatus,
              },
              tripLoad: { tripId: "trip-1", removedAt: movement.removedAt },
              pickupStop: { status: movement.pickupStopStatus },
              deliveryStop: { status: "Arrived" },
            }
          : null
      ),
    },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  lockLoadDriverRowsTx.mockResolvedValue([]);
  lockOrdersThenLoadsTx.mockResolvedValue(undefined);
  takeAdvisoryXactLock.mockResolvedValue(undefined);
  requireTripWritesEnabledTx.mockResolvedValue({ tripsEnabled: true });
});

describe("authorizeInspectionExecutionScope", () => {
  it("reauthorizes an unchanged Direct capture under canonical locks", async () => {
    const tx = txFixture();
    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        directScope,
        null
      )
    ).resolves.toEqual({ ok: true, replayed: false });
    expect(lockLoadDriverRowsTx).toHaveBeenCalledWith(tx, "org-1", ["driver-1"]);
    expect(lockOrdersThenLoadsTx).toHaveBeenCalledWith(tx, "org-1", [
      { loadId: "load-1", orderId: "order-1" },
    ]);
  });

  it("refuses an offline Direct token after dispatch releases the load to a Trip", async () => {
    const tx = txFixture({ tripLoads: [{ tripId: "trip-1" }] });

    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        directScope,
        null
      )
    ).resolves.toEqual({ ok: false, reason: "execution_owner_changed" });
  });

  it("refuses a scoped token after the child load is reassigned", async () => {
    const tx = txFixture({ driverId: "driver-2" });

    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        tripScope,
        null
      )
    ).resolves.toEqual({ ok: false, reason: "driver_assignment_changed" });
    expect(takeAdvisoryXactLock).toHaveBeenCalledWith(
      tx,
      "org-1:trip:trip-1"
    );
  });

  it("refuses a Trip token whose exact movement moved to another stop", async () => {
    const tx = txFixture({
      movement: { pickupStopId: "replacement-stop" },
    });

    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        tripScope,
        null
      )
    ).resolves.toEqual({ ok: false, reason: "trip_scope_changed" });
  });

  it("returns an exact signed lost-ACK replay before current owner checks", async () => {
    const tx = txFixture({
      driverId: "driver-2",
      tripLoads: [{ tripId: "trip-2" }],
      inspectionStatus: "PickupSigned",
      pickupClientMutationId: "pickup-request-1",
      pickupExecutionScope: directScope,
    });

    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        directScope,
        "pickup-request-1"
      )
    ).resolves.toEqual({ ok: true, replayed: true });
  });

  it("replays a committed Trip signature after feature disable and owner removal", async () => {
    const tx = txFixture({
      driverId: null,
      tripLoads: [],
      movement: null,
      inspectionStatus: "PickupSigned",
      pickupClientMutationId: "pickup-request-1",
      pickupExecutionScope: tripScope,
    });
    requireTripWritesEnabledTx.mockRejectedValue(
      new Error("Trip Operations is disabled")
    );

    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        tripScope,
        "pickup-request-1"
      )
    ).resolves.toEqual({ ok: true, replayed: true });
    expect(requireTripWritesEnabledTx).not.toHaveBeenCalled();
    expect(lockLoadDriverRowsTx).not.toHaveBeenCalled();
    expect(tx.load.findFirst).not.toHaveBeenCalled();
    expect(tx.vehicleMovement.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a matching mutation id whose signed authority does not match", async () => {
    const tx = txFixture({
      inspectionStatus: "PickupSigned",
      pickupClientMutationId: "pickup-request-1",
      pickupExecutionScope: tripScope,
    });

    await expect(
      authorizeInspectionExecutionScope(
        tx,
        "org-1",
        identity,
        "Pickup",
        directScope,
        "pickup-request-1"
      )
    ).resolves.toEqual({ ok: false, reason: "idempotency_collision" });
  });
});
