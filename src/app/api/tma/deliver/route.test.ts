/**
 * F5: the Mini App's delivery route is a SECOND front door to InTransit →
 * Delivered. It used to gate on one `take: 1` inspection and never ask about
 * COD, so a three-car load could be delivered with two cars never inspected and
 * a COD load with nobody having said what happened to the cash.
 *
 * `load-custody-gate.test.ts` proves the gate's semantics. This file proves the
 * ROUTE calls it and refuses BEFORE the status flip — a gate the route never
 * invokes is display-only enforcement (C-2).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import { tmaPtiFixture } from "@/lib/tma/pti-route.fixture";
import { DEFAULT_PTI_POLICY } from "@/lib/pti-policy-contract";
import { parsePtiOperationContext } from "@/lib/pti-operation-context";
import { getPtiOperationTasks } from "@/lib/pti-operation-tasks";
import type { Prisma } from "@prisma/client";

const requireTma = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const notifyOperatorDriverEvent = vi.fn();
const captureError = vi.fn();
const createLoadCheckin = vi.fn();
const readActiveTripOwner = vi.fn();
const takeLoadOwnerLock = vi.fn();

vi.mock("@/lib/require-tma", () => ({
  requireTma: (...args: unknown[]) => requireTma(...args),
  tmaAuditActor: () => ({ orgId: "org-1", userId: "tma:42", email: "", role: "driver" }),
}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));
vi.mock("@/lib/telegram/operator-driver-event", () => ({
  notifyOperatorDriverEvent: (...args: unknown[]) => notifyOperatorDriverEvent(...args),
}));
vi.mock("@/lib/load-checkin-server", () => ({
  createLoadCheckin: (...args: unknown[]) => createLoadCheckin(...args),
}));
vi.mock("@/lib/trips/ownership", () => ({
  readActiveTripOwner: (...args: unknown[]) => readActiveTripOwner(...args),
  takeLoadOwnerLock: (...args: unknown[]) => takeLoadOwnerLock(...args),
}));

import { POST } from "./route";

const ctx = { orgId: "org-1", role: "driver", driverId: "driver-1", telegramId: "42" };
const SIGNED = new Date("2026-08-16T12:00:00.000Z");

const request = () =>
  ({
    json: async () => ({ loadId: "load-1" }),
    headers: { get: () => null },
  }) as never;

const VINS: Record<string, string> = {
  v1: "1HGCM82633A004351",
  v2: "1HGCM82633A004352",
};

function vehicle(id: string) {
  return { id, rawVin: VINS[id], normalizedVin: VINS[id], vehicleInfo: `Car ${id}` };
}

function inspection(vehicleId: string | null, signed = true) {
  return {
    vehicleId,
    pickupSignedAt: SIGNED,
    deliverySignedAt: signed ? SIGNED : null,
    photos: [
      ...PHOTO_ANGLES.map((angle) => ({ phase: "Pickup", angle })),
      ...PHOTO_ANGLES.map((angle) => ({ phase: "Delivery", angle })),
    ],
  };
}

/** A load that clears every gate; each test spreads one problem onto it. */
function deliverableLoad(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    driverId: "driver-1",
    status: "InTransit",
    paymentTerms: null,
    deliveryDate: null,
    paymentMethod: "BILL",
    codCollection: null,
    assignedVehicles: [vehicle("v1")],
    inspections: [inspection("v1")],
    operationsExceptions: [],
    ...overrides,
  };
}

function txWith(load: Record<string, unknown> | null, updateCount = 1) {
  return {
    ...tmaPtiFixture(),
    load: {
      findFirst: vi.fn(async () => load),
      updateMany: vi.fn(async () => ({ count: updateCount })),
    },
    financials: {
      findFirst: vi.fn(async () => null),
      upsert: vi.fn(async () => ({})),
    },
  };
}

async function post(load: Record<string, unknown> | null, updateCount = 1) {
  const tx = txWith(load, updateCount);
  withOrg.mockImplementation((_org: string, fn: (t: unknown) => unknown) => fn(tx));
  const response = await POST(request());
  return { response, tx };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTma.mockResolvedValue(ctx);
  logAction.mockResolvedValue(undefined);
  notifyOperatorDriverEvent.mockResolvedValue(undefined);
  createLoadCheckin.mockResolvedValue(undefined);
  readActiveTripOwner.mockResolvedValue(null);
  takeLoadOwnerLock.mockResolvedValue(undefined);
});

describe("POST /api/tma/deliver — pre-existing guards still hold", () => {
  it("passes through a TMA authentication failure", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await POST(request())).status).toBe(401);
  });

  it("denies a load outside the driver's ownership scope", async () => {
    const { response, tx } = await post(null);
    expect(response.status).toBe(404);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("does not disclose Trip ownership for another driver's Load", async () => {
    readActiveTripOwner.mockResolvedValue({
      tripId: "foreign-trip",
      tripNumber: "TRIP-SECRET",
      status: "InProgress",
    });
    const { response, tx } = await post(null);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Load not found" });
    expect(readActiveTripOwner).not.toHaveBeenCalled();
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("returns 409 unless the owned load is InTransit", async () => {
    const { response, tx } = await post(deliverableLoad({ status: "Pending" }));
    expect(response.status).toBe(409);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("delivers a fully-inspected BILL load", async () => {
    const { response, tx } = await post(deliverableLoad());
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "InTransit", driverId: "driver-1" }),
        data: expect.objectContaining({ status: "Delivered" }),
      })
    );
  });
  it("records physical delivery and retains required unloading on its original pickup rig", async () => {
    const pickupAt = new Date(Date.now() - 60_000);
    const beforeLoading = { driverId: 'driver-1', truckId: 'original-truck', trailerId: null, eventAt: pickupAt.toISOString(), policyVersion: 1, required: false, timeZone: 'UTC' };
    const pti = tmaPtiFixture({ truckId: 'replacement-truck', policy: { ...DEFAULT_PTI_POLICY, requirement: 'required', afterUnloading: true }, workflow: { ptiOperationContext: { version: 1, beforeLoading }, pickupArrivedAt: null, inTransitAt: pickupAt } });
    const tx = { ...txWith(deliverableLoad()), ...pti };
    withOrg.mockImplementation((_org, fn) => fn(tx));
    expect((await POST(request())).status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
    expect(parsePtiOperationContext(pti.savedWorkflow()?.ptiOperationContext)?.afterUnloading).toMatchObject({ truckId: 'original-truck', required: true });
    expect(pti.savedWorkflow()?.state).toBe('Completed');
    const tasks = await getPtiOperationTasks({ orgId: 'org-1', driverId: 'driver-1', userId: 'tma:42', role: 'driver', email: '' }, [{ id: 'current', truckId: 'replacement-truck', trailerId: null, tripId: null }], DEFAULT_PTI_POLICY, tx as unknown as Prisma.TransactionClient);
    expect(tasks).toEqual([expect.objectContaining({ purpose: 'afterUnloading', truckId: 'original-truck', required: true, officeExceptionRequired: true })]);
  });
  it("does not create retroactive unloading debt for legacy work without a pickup snapshot", async () => {
    const pti = tmaPtiFixture({ policy: { ...DEFAULT_PTI_POLICY, requirement: 'required', afterUnloading: true }, workflow: { ptiOperationContext: null, pickupArrivedAt: null, inTransitAt: new Date() } });
    const tx = { ...txWith(deliverableLoad()), ...pti };
    withOrg.mockImplementation((_org, fn) => fn(tx));
    expect((await POST(request())).status).toBe(200);
    expect(pti.savedWorkflow()?.state).toBe('Completed');
    expect(pti.savedWorkflow()?.ptiOperationContext).toBeNull();
  });

  it("refuses a direct delivery call for a Trip-owned Load before any write", async () => {
    readActiveTripOwner.mockResolvedValue({
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
      status: "InProgress",
    });

    const { response, tx } = await post(deliverableLoad());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "This Load is controlled by TRIP-000001. Open the Trip to complete delivery.",
      code: "LOAD_TRIP_OWNED",
      tripId: "trip-1",
    });
    expect(takeLoadOwnerLock).toHaveBeenCalled();
    expect(tx.load.findFirst).toHaveBeenCalled();
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/tma/deliver — the manifest walk", () => {
  it("refuses a three-car load when only one car is inspected", async () => {
    const { response, tx } = await post(
      deliverableLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1")],
      })
    );
    expect(response.status).toBe(409);
    // The load-bearing assertion: no status flip happened.
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(notifyOperatorDriverEvent).not.toHaveBeenCalled();
  });

  it("refuses when a second car is inspected but never signed for delivery", async () => {
    const { response, tx } = await post(
      deliverableLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1"), inspection("v2", false)],
      })
    );
    expect(response.status).toBe(409);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("delivers once every assigned car has signed", async () => {
    const { response, tx } = await post(
      deliverableLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1"), inspection("v2")],
      })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });

  it("excludes a car the office waived, so the rest of the load can finish", async () => {
    const waived = vehicle("v2");
    const { response, tx } = await post(
      deliverableLoad({
        assignedVehicles: [vehicle("v1"), waived],
        inspections: [inspection("v1")],
        operationsExceptions: [
          {
            vehicleId: waived.id,
            vehicleVin: waived.normalizedVin,
            vehicleLabel: waived.vehicleInfo,
          },
        ],
      })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });

  it("still delivers a legacy load carrying no per-vehicle rows at all", async () => {
    // A driver already in the field must not be stranded by a stricter rule
    // landing under them.
    const { response, tx } = await post(
      deliverableLoad({ assignedVehicles: [], inspections: [inspection(null)] })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });

  it("still refuses a legacy load whose single inspection is unsigned", async () => {
    const { response, tx } = await post(
      deliverableLoad({ assignedVehicles: [], inspections: [inspection(null, false)] })
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Sign the complete pickup and delivery inspections before completion.",
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/tma/deliver — cash owed at the door", () => {
  it("refuses a COD load with no collection recorded", async () => {
    const { response, tx } = await post(
      deliverableLoad({ paymentMethod: "COD", codCollection: null })
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error:
        "Record the collection outcome for this stop, including if you could not collect.",
    });
    // A COD load flipping Delivered with zero COD resolution was the money half
    // of F5.
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(notifyOperatorDriverEvent).not.toHaveBeenCalled();
  });

  it("delivers a COD load once the driver reported an outcome", async () => {
    const { response, tx } = await post(
      deliverableLoad({ paymentMethod: "COD", codCollection: { id: "cod-1", driverId: "driver-1", collectionStage: "Delivery" } })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });

  it("leaves a BILL load unaffected by the COD rule", async () => {
    const { response } = await post(deliverableLoad({ paymentMethod: "BILL" }));
    expect(response.status).toBe(200);
  });
});
