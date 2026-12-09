import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

/**
 * POST /api/tma/checkin route-logic tests — the check-in THROTTLE (max 1 per load
 * per 5 min) and the ownership/driver-resolution branches. requireTma is mocked to
 * a fixed context; withOrg runs the callback against a controllable fake tx
 * (invoice.test.ts mock-withOrg style) so we assert the create/throttle decision
 * without a DB.
 */
const requireTma = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const captureError = vi.fn();
const notifyOperatorDriverEvent = vi.fn();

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
vi.mock("@/lib/telegram/operator-driver-event", () => ({
  notifyOperatorDriverEvent: (...a: unknown[]) => notifyOperatorDriverEvent(...a),
}));

import { POST } from "./route";

const DRIVER_CTX = { orgId: "org_1", role: "driver", driverId: "drv_1", telegramId: "42" };

/** A request whose json() yields the given body. */
function reqWith(body: unknown): { json: () => Promise<unknown>; headers: { get: () => null } } {
  return { json: () => Promise.resolve(body), headers: { get: () => null } };
}

/** Build a fake tx whose loadCheckin.findFirst returns `recent` and records creates. */
function fakeTx(opts: {
  load: unknown;
  recentCheckin: unknown;
  created?: unknown[];
}) {
  return {
    $queryRaw: vi.fn().mockResolvedValue(opts.load ? [{ id: "l1" }] : []),
    load: { findFirst: vi.fn().mockResolvedValue(opts.load) },
    loadCheckin: {
      findFirst: vi.fn().mockResolvedValue(opts.recentCheckin),
      create: vi.fn().mockImplementation((args: { data: unknown }) => {
        opts.created?.push(args.data);
        return Promise.resolve({ id: "chk_1", ...(args.data as object) });
      }),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTma.mockResolvedValue(DRIVER_CTX);
  logAction.mockResolvedValue(undefined);
  // withOrg just runs the callback against whatever tx the test set on it.
  withOrg.mockImplementation((_org: string, fn: (tx: unknown) => unknown) => fn((withOrg as unknown as { _tx: unknown })._tx));
});

function setTx(tx: unknown) {
  (withOrg as unknown as { _tx: unknown })._tx = tx;
}

describe("POST /api/tma/checkin", () => {
  it("short-circuits when requireTma returns a NextResponse (auth failure)", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    const res = await POST(reqWith({ loadId: "l1", lat: 0, lng: 0 }) as never);
    expect(res.status).toBe(401);
  });

  it("400s on out-of-range coordinates (zod bound)", async () => {
    const res = await POST(reqWith({ loadId: "l1", lat: 200, lng: 0 }) as never);
    expect(res.status).toBe(400);
  });

  it("404s when the driver does not own the load", async () => {
    setTx(fakeTx({ load: null, recentCheckin: null }));
    const res = await POST(reqWith({ loadId: "l1", lat: 10, lng: 20 }) as never);
    expect(res.status).toBe(404);
  });

  it("creates a check-in when the load is owned and none is recent", async () => {
    const created: unknown[] = [];
    setTx(fakeTx({ load: { id: "l1", driverId: "drv_1" }, recentCheckin: null, created }));
    const res = await POST(reqWith({ loadId: "l1", lat: 10, lng: 20, accuracy: 5 }) as never);
    expect(res.status).toBe(200);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ orgId: "org_1", loadId: "l1", driverId: "drv_1", lat: 10, lng: 20, accuracy: 5 });
    expect(logAction).toHaveBeenCalled();
    expect(notifyOperatorDriverEvent).toHaveBeenCalledWith("org_1", "l1", "Location check-in");
    const tx = (withOrg as unknown as { _tx: ReturnType<typeof fakeTx> })._tx;
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.loadCheckin.findFirst.mock.invocationCallOrder[0]);
  });

  it("409s 'Checked in recently' when a check-in landed inside the throttle window", async () => {
    const created: unknown[] = [];
    setTx(fakeTx({ load: { id: "l1", driverId: "drv_1" }, recentCheckin: { id: "chk_prev" }, created }));
    const res = await POST(reqWith({ loadId: "l1", lat: 10, lng: 20 }) as never);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("Checked in recently");
    expect(created).toHaveLength(0); // never created a second row
    expect(notifyOperatorDriverEvent).not.toHaveBeenCalled();
  });

  it("defaults accuracy to null when the device omits it", async () => {
    const created: unknown[] = [];
    setTx(fakeTx({ load: { id: "l1", driverId: "drv_1" }, recentCheckin: null, created }));
    await POST(reqWith({ loadId: "l1", lat: 1, lng: 2 }) as never);
    expect((created[0] as { accuracy: unknown }).accuracy).toBeNull();
  });
});
