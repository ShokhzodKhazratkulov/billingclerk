import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import { tmaPtiFixture } from "@/lib/tma/pti-route.fixture";
import { DEFAULT_PTI_POLICY } from "@/lib/pti-policy-contract";
import { parsePtiOperationContext } from "@/lib/pti-operation-context";

const requireTma = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const notifyOperatorDriverEvent = vi.fn();
const captureError = vi.fn();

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

import { POST } from "./route";

const ctx = { orgId: "org-1", role: "driver", driverId: "driver-1", telegramId: "42" };
const request = () => ({
  json: async () => ({ loadId: "load-1" }),
  headers: { get: () => null },
}) as never;

const SIGNED = new Date("2026-08-16T12:00:00.000Z");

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
    pickupSignedAt: signed ? SIGNED : null,
    deliverySignedAt: null,
    photos: PHOTO_ANGLES.map((angle) => ({ phase: "Pickup", angle })),
  };
}

/** A load that clears every gate; each test spreads one problem onto it. */
function startableLoad(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    driverId: "driver-1",
    status: "Pending",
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
    tripLoad: { findFirst: vi.fn(async () => null) },
    load: {
      findFirst: vi.fn(async () => load),
      updateMany: vi.fn(async () => ({ count: updateCount })),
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
});

describe("POST /api/tma/start", () => {
  it("passes through a TMA authentication failure", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await POST(request())).status).toBe(401);
  });

  it("denies a load outside the driver's ownership scope", async () => {
    const { response, tx } = await post(null);
    expect(response.status).toBe(404);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("returns 409 unless the owned load is Pending", async () => {
    const { response, tx } = await post(startableLoad({ status: "InTransit" }));
    expect(response.status).toBe(409);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("rejects transit until pickup evidence is signed", async () => {
    const { response, tx } = await post(
      startableLoad({ assignedVehicles: [], inspections: [inspection(null, false)] })
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Sign the complete pickup inspection before starting transit.",
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("atomically starts the load, audits in-tx, and awaits operator notification", async () => {
    const tx = txWith(startableLoad());
    withOrg.mockImplementation((_org, fn) => fn(tx));
    let release = () => {};
    notifyOperatorDriverEvent.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    let settled = false;
    const pending = POST(request()).then((response) => { settled = true; return response; });
    await vi.waitFor(() => expect(notifyOperatorDriverEvent).toHaveBeenCalled());
    expect(settled).toBe(false);
    expect(tx.load.updateMany).toHaveBeenCalledWith({
      where: { id: "load-1", orgId: "org-1", driverId: "driver-1", status: "Pending" },
      data: { status: "InTransit" },
    });
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "load.start" }), tx);
    release();
    expect((await pending).status).toBe(200);
  });

  it("returns 409 when another transition wins the atomic claim", async () => {
    const { response } = await post(startableLoad(), 0);
    expect(response.status).toBe(409);
    expect(notifyOperatorDriverEvent).not.toHaveBeenCalled();
  });
  it("captures an original-rig anchor for an after-unloading-only policy without inventing arrival", async () => {
    const pti = tmaPtiFixture({ truckId: 'current-truck', routineReport: true, policy: { ...DEFAULT_PTI_POLICY, requirement: 'required', afterUnloading: true } });
    const tx = { ...txWith(startableLoad()), ...pti };
    withOrg.mockImplementation((_org, fn) => fn(tx));
    expect((await POST(request())).status).toBe(200);
    expect(parsePtiOperationContext(pti.savedWorkflow()?.ptiOperationContext)?.beforeLoading).toMatchObject({ truckId: 'current-truck', driverId: 'driver-1', required: false });
    expect(pti.savedWorkflow()?.pickupArrivedAt).toBeNull();
    expect(pti.savedWorkflow()?.inTransitAt).toBeInstanceOf(Date);
  });
});

/**
 * F5: this route is a SECOND front door to Pending → InTransit. It used to gate
 * on one `take: 1` inspection, so a three-car load could leave the yard with
 * two cars never inspected. `load-custody-gate.test.ts` owns the semantics;
 * these prove the ROUTE calls the gate and refuses BEFORE the status flip.
 */
describe("POST /api/tma/start — the manifest walk", () => {
  it("refuses a two-car load when only one car is inspected", async () => {
    const { response, tx } = await post(
      startableLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1")],
      })
    );
    expect(response.status).toBe(409);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(notifyOperatorDriverEvent).not.toHaveBeenCalled();
  });

  it("refuses when a second car is inspected but never signed", async () => {
    const { response, tx } = await post(
      startableLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1"), inspection("v2", false)],
      })
    );
    expect(response.status).toBe(409);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("starts once every assigned car has signed pickup", async () => {
    const { response, tx } = await post(
      startableLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1"), inspection("v2")],
      })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });

  it("excludes a car the office waived, so the rest of the load can move", async () => {
    const waived = vehicle("v2");
    const { response, tx } = await post(
      startableLoad({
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

  it("still starts a legacy load carrying no per-vehicle rows at all", async () => {
    const { response, tx } = await post(
      startableLoad({ assignedVehicles: [], inspections: [inspection(null)] })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });

  it("does NOT ask about COD at pickup — the cash question is at the door", async () => {
    const { response, tx } = await post(
      startableLoad({ paymentMethod: "COD", codCollection: null })
    );
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenCalled();
  });
});
