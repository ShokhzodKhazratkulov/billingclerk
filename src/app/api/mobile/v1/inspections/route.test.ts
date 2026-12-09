import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMobileContext = vi.fn();
const withOrg = vi.fn();
const getOrCreateActiveInspection = vi.fn();
const rotateInspectionToken = vi.fn();
const logAction = vi.fn();
const takeAdvisoryXactLock = vi.fn();
const requireTripWritesEnabledTx = vi.fn();
const lockLoadDriverRowsTx = vi.fn();
const lockOrdersThenLoadsTx = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/inspection", () => ({
  getOrCreateActiveInspection: (...args: unknown[]) =>
    getOrCreateActiveInspection(...args),
  rotateInspectionToken: (...args: unknown[]) =>
    rotateInspectionToken(...args),
  VehicleSelectionRequiredError: class VehicleSelectionRequiredError extends Error {},
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));
vi.mock("@/lib/advisory-lock", () => ({
  takeAdvisoryXactLock: (...args: unknown[]) => takeAdvisoryXactLock(...args),
}));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: (...args: unknown[]) =>
    requireTripWritesEnabledTx(...args),
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
}));
vi.mock("@/lib/p6/load-update-guard", () => ({
  lockLoadDriverRowsTx: (...args: unknown[]) =>
    lockLoadDriverRowsTx(...args),
  lockOrdersThenLoadsTx: (...args: unknown[]) =>
    lockOrdersThenLoadsTx(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/prisma-errors", () => ({ isUniqueViolation: () => false }));

import { NextRequest } from "next/server";
import { TripOperationsDisabledError } from "@/lib/trips/settings";
import { POST } from "./route";

const actor = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

const tripScope = {
  tripId: "trip-1",
  stopId: "pickup-stop",
  movementId: "movement-1",
};

function request(
  phase: "Pickup" | "Delivery",
  vehicleId = "vehicle-1",
  scope?: typeof tripScope
) {
  return new NextRequest("https://example.com/api/mobile/v1/inspections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      loadId: "load-1",
      phase,
      vehicleId,
      ...(scope ? { tripScope: scope } : {}),
    }),
  });
}

function txWith(
  state: string,
  vehicleId = "vehicle-1",
  assignedVehicles: { id: string }[] = [{ id: "vehicle-1" }]
) {
  return {
    load: {
      findFirst: vi.fn(async () => ({
        id: "load-1",
        orderId: "order-1",
        driverId: "driver-1",
        status: phaseLoadStatus(state),
        driverWorkflow: { state, vehicleId },
        assignedVehicles,
        tripLoads: [] as Array<{ tripId: string }>,
      })),
    },
  };
}

function phaseLoadStatus(state: string) {
  return ["InTransit", "DeliveryArrived", "DeliveryInspected", "Completed"].includes(
    state
  )
    ? "InTransit"
    : "Pending";
}

function tripTx(overrides: {
  tripDriverId?: string;
  tripStatus?: string;
  movementStatus?: string;
  pickupStopId?: string;
  pickupStopStatus?: string;
  deliveryStopId?: string;
  deliveryStopStatus?: string;
  removedAt?: Date | null;
  tripLoadTripId?: string;
  loadStatus?: string;
} = {}) {
  const tx = txWith("Assigned");
  tx.load.findFirst.mockResolvedValue({
    id: "load-1",
    orderId: "order-1",
    driverId: "driver-1",
    status: overrides.loadStatus ?? "Pending",
    driverWorkflow: { state: "Assigned", vehicleId: "vehicle-1" },
    assignedVehicles: [{ id: "vehicle-1" }],
    tripLoads: [{ tripId: "trip-1" }],
  });
  return Object.assign(tx, {
    vehicleMovement: {
      findFirst: vi.fn(async () => ({
        status: overrides.movementStatus ?? "Planned",
        pickupStopId: overrides.pickupStopId ?? "pickup-stop",
        deliveryStopId: overrides.deliveryStopId ?? "delivery-stop",
        trip: {
          driverId: overrides.tripDriverId ?? "driver-1",
          status: overrides.tripStatus ?? "InProgress",
        },
        tripLoad: {
          tripId: overrides.tripLoadTripId ?? "trip-1",
          removedAt: overrides.removedAt ?? null,
        },
        pickupStop: { status: overrides.pickupStopStatus ?? "Arrived" },
        deliveryStop: { status: overrides.deliveryStopStatus ?? "Arrived" },
      })),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(actor);
  getOrCreateActiveInspection.mockImplementation(
    async (_orgId, _loadId, _tx, vehicleId) => ({
      id: "inspection-1",
      vehicleId,
    })
  );
  rotateInspectionToken.mockResolvedValue({ token: "token-1" });
  logAction.mockResolvedValue(undefined);
  takeAdvisoryXactLock.mockResolvedValue(undefined);
  requireTripWritesEnabledTx.mockResolvedValue({ tripsEnabled: true });
  lockLoadDriverRowsTx.mockResolvedValue(undefined);
  lockOrdersThenLoadsTx.mockResolvedValue(undefined);
});

describe("POST /api/mobile/v1/inspections", () => {
  it("rejects pickup capture before the server workflow reaches VIN verified", async () => {
    const tx = txWith("PickupArrived");
    withOrg.mockImplementation((_org, callback) => callback(tx));
    const response = await POST(request("Pickup"));
    expect(response.status).toBe(409);
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("rejects delivery capture before server-recorded delivery arrival", async () => {
    const tx = txWith("InTransit");
    withOrg.mockImplementation((_org, callback) => callback(tx));
    const response = await POST(request("Delivery"));
    expect(response.status).toBe(409);
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("mints the pickup capture only for the VIN-verified vehicle", async () => {
    const tx = txWith("VinVerified");
    withOrg.mockImplementation((_org, callback) => callback(tx));
    const response = await POST(request("Pickup"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      inspectionId: "inspection-1",
      token: "token-1",
      phase: "Pickup",
    });
    expect(getOrCreateActiveInspection).toHaveBeenCalledWith(
      "org-1",
      "load-1",
      tx,
      "vehicle-1"
    );
    expect(rotateInspectionToken).toHaveBeenCalledWith(
      "org-1",
      "inspection-1",
      "Pickup",
      {
        kind: "Direct",
        driverId: "driver-1",
        loadId: "load-1",
        vehicleId: "vehicle-1",
      },
      tx
    );
  });

  it("mints a SECOND assigned vehicle even though VIN validation pinned the first", async () => {
    // The completion gate requires evidence for every assigned vehicle, but
    // validate-vin pins only one. Refusing the rest here left the driver of a
    // multi-car load with a correct refusal and no way to satisfy it — they
    // could not open an inspection for vehicle 2 at all.
    const tx = txWith("VinVerified", "vehicle-1", [
      { id: "vehicle-1" },
      { id: "vehicle-2" },
    ]);
    withOrg.mockImplementation((_org, callback) => callback(tx));
    const response = await POST(request("Pickup", "vehicle-2"));
    expect(response.status).toBe(200);
    expect(getOrCreateActiveInspection).toHaveBeenCalledWith(
      "org-1",
      "load-1",
      tx,
      "vehicle-2"
    );
  });

  it("still rejects a vehicle that is not on the manifest", async () => {
    const tx = txWith("VinVerified", "vehicle-1", [{ id: "vehicle-1" }]);
    withOrg.mockImplementation((_org, callback) => callback(tx));
    const response = await POST(request("Pickup", "vehicle-9"));
    expect(response.status).toBe(409);
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("requires explicit Trip scope when Trip execution owns the driver's load", async () => {
    const tx = txWith("VinVerified");
    tx.load.findFirst.mockResolvedValue({
      id: "load-1",
      orderId: "order-1",
      driverId: "driver-1",
      status: "Pending",
      driverWorkflow: { state: "VinVerified", vehicleId: "vehicle-1" },
      assignedVehicles: [{ id: "vehicle-1" }],
      tripLoads: [{ tripId: "trip-1" }],
    });
    withOrg.mockImplementation((_org, callback) => callback(tx));

    const response = await POST(request("Pickup"));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "trip_scope_required",
    });
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("rejects an incomplete Trip scope at the request boundary", async () => {
    const response = await POST(
      new NextRequest("https://example.com/api/mobile/v1/inspections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          loadId: "load-1",
          vehicleId: "vehicle-1",
          phase: "Pickup",
          tripScope: { tripId: "trip-1", stopId: "pickup-stop" },
        }),
      })
    );

    expect(response.status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("does not let an office role borrow the driver-only Trip capture scope", async () => {
    requireMobileContext.mockResolvedValue({
      ...actor,
      role: "dispatcher",
      driverId: null,
    });

    const response = await POST(request("Pickup", "vehicle-1", tripScope));

    expect(response.status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("mints a Trip pickup token only after exact locked reauthorization", async () => {
    const tx = tripTx();
    withOrg.mockImplementation((_org, callback) => callback(tx));

    const response = await POST(request("Pickup", "vehicle-1", tripScope));

    expect(response.status).toBe(200);
    expect(requireTripWritesEnabledTx).toHaveBeenCalledWith(tx, "org-1");
    expect(lockLoadDriverRowsTx).toHaveBeenCalledWith(tx, "org-1", ["driver-1"]);
    expect(lockOrdersThenLoadsTx).toHaveBeenCalledWith(tx, "org-1", [
      { loadId: "load-1", orderId: "order-1" },
    ]);
    expect(takeAdvisoryXactLock).toHaveBeenCalledWith(tx, "org-1:trip:trip-1");
    expect(lockLoadDriverRowsTx.mock.invocationCallOrder[0]).toBeLessThan(
      lockOrdersThenLoadsTx.mock.invocationCallOrder[0]
    );
    expect(lockOrdersThenLoadsTx.mock.invocationCallOrder[0]).toBeLessThan(
      takeAdvisoryXactLock.mock.invocationCallOrder[0]
    );
    expect(tx.load.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "load-1",
          orgId: "org-1",
          driverId: "driver-1",
        }),
      })
    );
    expect(tx.vehicleMovement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "movement-1",
          orgId: "org-1",
          tripId: "trip-1",
          loadId: "load-1",
          vehicleId: "vehicle-1",
          removedAt: null,
        },
      })
    );
    expect(getOrCreateActiveInspection).toHaveBeenCalledWith(
      "org-1",
      "load-1",
      tx,
      "vehicle-1"
    );
    expect(rotateInspectionToken).toHaveBeenCalledWith(
      "org-1",
      "inspection-1",
      "Pickup",
      {
        kind: "Trip",
        driverId: "driver-1",
        loadId: "load-1",
        vehicleId: "vehicle-1",
        ...tripScope,
      },
      tx
    );
    expect(logAction).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        changes: expect.objectContaining({
          tripId: "trip-1",
          stopId: "pickup-stop",
          movementId: "movement-1",
        }),
      }),
      tx
    );
  });

  it("authorizes delivery only for the exact picked-up movement and delivery stop", async () => {
    const tx = tripTx({ movementStatus: "PickedUp", loadStatus: "InTransit" });
    withOrg.mockImplementation((_org, callback) => callback(tx));

    const response = await POST(
      request("Delivery", "vehicle-1", {
        ...tripScope,
        stopId: "delivery-stop",
      })
    );

    expect(response.status).toBe(200);
    expect(getOrCreateActiveInspection).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "a caller-supplied stop that is not the movement phase stop",
      scope: { ...tripScope, stopId: "other-stop" },
      overrides: {},
      reason: "trip_scope_invalid",
    },
    {
      name: "a future stop",
      scope: tripScope,
      overrides: { pickupStopStatus: "Planned" },
      reason: "trip_stop_not_arrived",
    },
    {
      name: "a movement that already changed state",
      scope: tripScope,
      overrides: { movementStatus: "PickedUp" },
      reason: "trip_movement_state_conflict",
    },
    {
      name: "a Trip assigned to another driver",
      scope: tripScope,
      overrides: { tripDriverId: "driver-2" },
      reason: "trip_scope_invalid",
    },
    {
      name: "a movement linked through another Trip's membership",
      scope: tripScope,
      overrides: { tripLoadTripId: "trip-2" },
      reason: "trip_scope_invalid",
    },
  ])("refuses $name after reauthorization", async ({ scope, overrides, reason }) => {
    const tx = tripTx(overrides);
    withOrg.mockImplementation((_org, callback) => callback(tx));

    const response = await POST(request("Pickup", "vehicle-1", scope));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ reason });
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("refuses if the Load's owning Order changed before the canonical locks landed", async () => {
    const tx = tripTx();
    tx.load.findFirst
      .mockReset()
      .mockResolvedValueOnce({
        id: "load-1",
        orderId: "order-before",
        driverId: "driver-1",
        status: "Pending",
        driverWorkflow: { state: "Assigned", vehicleId: "vehicle-1" },
        assignedVehicles: [{ id: "vehicle-1" }],
        tripLoads: [{ tripId: "trip-1" }],
      })
      .mockResolvedValueOnce({
        id: "load-1",
        orderId: "order-after",
        driverId: "driver-1",
        status: "Pending",
        driverWorkflow: { state: "Assigned", vehicleId: "vehicle-1" },
        assignedVehicles: [{ id: "vehicle-1" }],
        tripLoads: [{ tripId: "trip-1" }],
      });
    withOrg.mockImplementation((_org, callback) => callback(tx));

    const response = await POST(request("Pickup", "vehicle-1", tripScope));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "trip_scope_invalid",
    });
    expect(tx.vehicleMovement.findFirst).not.toHaveBeenCalled();
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("fails closed when Trip Operations is disabled", async () => {
    const tx = tripTx();
    withOrg.mockImplementation((_org, callback) => callback(tx));
    requireTripWritesEnabledTx.mockRejectedValue(
      new TripOperationsDisabledError()
    );

    const response = await POST(request("Pickup", "vehicle-1", tripScope));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      reason: "trip_operations_disabled",
    });
    expect(takeAdvisoryXactLock).not.toHaveBeenCalled();
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });
});
