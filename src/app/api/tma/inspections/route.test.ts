import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireTma = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const captureError = vi.fn();
const isUniqueViolation = vi.fn();
const getOrCreateActiveInspection = vi.fn();
const rotateInspectionToken = vi.fn();

vi.mock("@/lib/require-tma", () => ({
  requireTma: (...a: unknown[]) => requireTma(...a),
  tmaAuditActor: (ctx: { telegramId: string; orgId: string; role: string }) => ({
    userId: `tma:${ctx.telegramId}`,
    email: "",
    orgId: ctx.orgId,
    role: ctx.role,
  }),
}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...a: unknown[]) => withOrg(...a) }));
vi.mock("@/lib/audit", () => ({ logAction: (...a: unknown[]) => logAction(...a) }));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));
vi.mock("@/lib/prisma-errors", () => ({
  isUniqueViolation: (...a: unknown[]) => isUniqueViolation(...a),
}));
vi.mock("@/lib/inspection", () => {
  class VehicleSelectionRequiredError extends Error {
    constructor(message?: string) {
      super(message || "Choose a Vehicle before starting an inspection on a multi-Vehicle Load.");
      this.name = "VehicleSelectionRequiredError";
    }
  }
  return {
    VehicleSelectionRequiredError,
    getOrCreateActiveInspection: (...a: unknown[]) => getOrCreateActiveInspection(...a),
    rotateInspectionToken: (...a: unknown[]) => rotateInspectionToken(...a),
  };
});

import { VehicleSelectionRequiredError } from "@/lib/inspection";

import { POST } from "./route";

const ctx = { orgId: "org-1", role: "driver", driverId: "driver-1", telegramId: "42" };
const ownerCtx = { orgId: "org-1", role: "owner", driverId: null, telegramId: "43" };

function req(body: unknown): { json: () => Promise<unknown>; headers: { get: () => null } } {
  return {
    json: () => Promise.resolve(body),
    headers: { get: () => null },
  };
}

function txForLoad(found = true) {
  return {
    load: {
      findFirst: vi.fn(async () =>
        found ? { id: "load-1", driverId: "driver-1" } : null
      ),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTma.mockResolvedValue(ctx);
  isUniqueViolation.mockReturnValue(false);
  logAction.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/tma/inspections", () => {
  it("passes through auth failure", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    const res = await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "veh_1" }) as never);
    expect(res.status).toBe(401);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("starts inspection and mints a token using the selected vehicle when provided", async () => {
    withOrg.mockImplementation((_org, fn) => fn(txForLoad(true)));
    rotateInspectionToken.mockResolvedValue({ token: "tok_1" });
    getOrCreateActiveInspection.mockResolvedValue({ id: "insp_1", vehicleId: "veh_1" });

    const res = await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "veh_1" }) as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: "tok_1", phase: "Pickup", inspectionId: "insp_1" });
    expect(getOrCreateActiveInspection).toHaveBeenCalledWith("org-1", "load-1", expect.any(Object), "veh_1");
    expect(rotateInspectionToken).toHaveBeenCalledWith(
      "org-1",
      "insp_1",
      "Pickup",
      {
        kind: "Direct",
        driverId: "driver-1",
        loadId: "load-1",
        vehicleId: "veh_1",
      },
      expect.any(Object)
    );
  });

  it("normalizes blank vehicleId to no explicit vehicleId and still allows fallback in shared logic", async () => {
    withOrg.mockImplementation((_org, fn) => fn(txForLoad(true)));
    rotateInspectionToken.mockResolvedValue({ token: "tok_2" });
    getOrCreateActiveInspection.mockResolvedValue({ id: "insp_2", vehicleId: "veh_1" });

    const res = await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "   " }) as never);
    expect(res.status).toBe(200);
    expect(getOrCreateActiveInspection).toHaveBeenCalledWith("org-1", "load-1", expect.any(Object), undefined);
    expect(await res.json()).toEqual({ token: "tok_2", phase: "Pickup", inspectionId: "insp_2" });
  });

  it("returns 404 when the load is not found / unavailable for this driver", async () => {
    withOrg.mockImplementation((_org, fn) => fn(txForLoad(false)));
    const res = await POST(req({ loadId: "load-1", phase: "Pickup" }) as never);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Load not found" });
    expect(getOrCreateActiveInspection).not.toHaveBeenCalled();
  });

  it("scopes the load lookup by driverId for a driver ctx before minting", async () => {
    const tx = txForLoad(true);
    withOrg.mockImplementation((_org, fn) => fn(tx));
    rotateInspectionToken.mockResolvedValue({ token: "tok_3" });
    getOrCreateActiveInspection.mockResolvedValue({ id: "insp_3", vehicleId: "veh_1" });

    await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "veh_1" }) as never);

    expect(tx.load.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "load-1",
          orgId: "org-1",
          driverId: "driver-1",
        }),
      })
    );
  });

  it("does NOT scope the load lookup by driverId for an owner ctx", async () => {
    requireTma.mockResolvedValue(ownerCtx);
    const tx = txForLoad(true);
    withOrg.mockImplementation((_org, fn) => fn(tx));
    rotateInspectionToken.mockResolvedValue({ token: "tok_4" });
    getOrCreateActiveInspection.mockResolvedValue({ id: "insp_4", vehicleId: "veh_1" });

    await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "veh_1" }) as never);

    expect(tx.load.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "load-1",
          orgId: "org-1",
        }),
      })
    );
    const calledWhere = (tx.load.findFirst as ReturnType<typeof vi.fn>).mock.calls[0][0]?.where;
    expect(calledWhere).not.toHaveProperty("driverId");
  });

  it("returns a selection error when vehicle resolution is required", async () => {
    const err = new VehicleSelectionRequiredError("Choose a Vehicle before starting an inspection on a multi-Vehicle Load.");
    withOrg.mockImplementation((_org, fn) => fn(txForLoad(true)));
    getOrCreateActiveInspection.mockRejectedValue(err);
    const res = await POST(req({ loadId: "load-1", phase: "Pickup" }) as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: err.message });
  });

  it("retries once on a unique-violation (double-tap race) and succeeds on the second attempt", async () => {
    const uniqueError = Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "P2002",
    });
    isUniqueViolation.mockImplementation((error: unknown) => error === uniqueError);

    withOrg
      .mockImplementationOnce((_org, fn) => fn(txForLoad(true)))
      .mockImplementationOnce((_org, fn) => fn(txForLoad(true)));
    getOrCreateActiveInspection
      .mockRejectedValueOnce(uniqueError)
      .mockResolvedValueOnce({ id: "insp_5", vehicleId: "veh_1" });
    rotateInspectionToken.mockResolvedValue({ token: "tok_5" });

    const res = await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "veh_1" }) as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: "tok_5", phase: "Pickup", inspectionId: "insp_5" });
    expect(withOrg).toHaveBeenCalledTimes(2);
    expect(getOrCreateActiveInspection).toHaveBeenCalledTimes(2);
  });

  it("returns 409 when the retried attempt also fails with a unique-violation", async () => {
    const uniqueError = Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "P2002",
    });
    isUniqueViolation.mockImplementation((error: unknown) => error === uniqueError);

    withOrg
      .mockImplementationOnce((_org, fn) => fn(txForLoad(true)))
      .mockImplementationOnce((_org, fn) => fn(txForLoad(true)));
    getOrCreateActiveInspection.mockRejectedValue(uniqueError);

    const res = await POST(req({ loadId: "load-1", phase: "Pickup", vehicleId: "veh_1" }) as never);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "An inspection is already being created for this load. Try again.",
    });
    expect(withOrg).toHaveBeenCalledTimes(2);
    expect(getOrCreateActiveInspection).toHaveBeenCalledTimes(2);
  });
});
