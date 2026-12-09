import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireRole = vi.fn();
const requireTma = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const notify = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-role", () => ({ requireRole: (...args: unknown[]) => requireRole(...args) }));
vi.mock("@/lib/require-tma", () => ({
  requireTma: (...args: unknown[]) => requireTma(...args),
  tmaAuditActor: (ctx: { orgId: string; telegramId: string; role: string }) =>
    ({ orgId: ctx.orgId, userId: `tma:${ctx.telegramId}`, email: "", role: ctx.role }),
}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));
vi.mock("@/lib/telegram/operator-driver-event", () => ({ notifyOperatorDriverEvent: (...args: unknown[]) => notify(...args) }));

import { PATCH } from "./route";

const webActor = { orgId: "org-1", role: "dispatcher", userId: "user-1", email: "d@example.com" };
const tmaActor = { orgId: "org-1", role: "driver", driverId: "driver-1", telegramId: "42" };

function request(reason: string | null, tma = false) {
  const headers = new Headers();
  if (tma) headers.set("x-telegram-init-data", "signed");
  return { json: async () => ({ loadId: "load-1", reason }), headers } as never;
}

function txFor(
  found = true,
  status = "Pending",
  updateCount = found ? 1 : 0,
  current: { delayReason?: string | null; delayedAt?: Date | null } = {}
) {
  return {
    load: {
      findFirst: vi.fn(async () =>
        found ? { id: "load-1", status, ...current } : null
      ),
      updateMany: vi.fn(async () => ({ count: updateCount })),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(webActor);
  requireTma.mockResolvedValue(tmaActor);
  logAction.mockResolvedValue(undefined);
  notify.mockResolvedValue(undefined);
});

describe("PATCH /api/tma/delay", () => {
  it("enforces the web dispatcher role gate", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await PATCH(request("Traffic"))).status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("sets and clears the bounded delay fields in-org with an in-tx audit", async () => {
    const tx = txFor();
    withOrg.mockImplementation((_org, fn) => fn(tx));
    expect((await PATCH(request("Traffic near I-80"))).status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: "load-1", orgId: "org-1", status: { in: ["Pending", "InTransit"] } },
      data: { delayReason: "Traffic near I-80", delayedAt: expect.any(Date) },
    }));
    expect(logAction).toHaveBeenCalledWith(expect.objectContaining(webActor), expect.objectContaining({ action: "load.delay.set" }), tx);
    expect((await PATCH(request(null))).status).toBe(200);
    expect(tx.load.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { delayReason: null, delayedAt: null },
    }));
  });

  it("rejects a blank or oversized reason before any database work", async () => {
    expect((await PATCH(request("   "))).status).toBe(400);
    expect((await PATCH(request("x".repeat(301)))).status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("scopes a TMA driver to their own assigned load", async () => {
    const tx = txFor(false);
    withOrg.mockImplementation((_org, fn) => fn(tx));
    expect((await PATCH(request("Traffic", true))).status).toBe(404);
    // The WHERE clause is the tenancy guard and is unchanged. The select now
    // also reads the current delay so a replay can be recognised before it
    // re-stamps the timestamp, duplicates the audit row and re-notifies.
    expect(tx.load.findFirst).toHaveBeenCalledWith({
      where: { id: "load-1", orgId: "org-1", driverId: "driver-1" },
      select: { id: true, status: true, delayReason: true, delayedAt: true },
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("awaits a TMA operator notification with the delay reason", async () => {
    const tx = txFor();
    withOrg.mockImplementation((_org, fn) => fn(tx));
    let release = () => {};
    notify.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    let settled = false;
    const pending = PATCH(request("Road closure", true)).then((response) => { settled = true; return response; });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("org-1", "load-1", "Delay reported", "Road closure"));
    expect(settled).toBe(false);
    expect(tx.load.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "load-1", orgId: "org-1", driverId: "driver-1", status: { in: ["Pending", "InTransit"] } },
    }));
    release();
    expect((await pending).status).toBe(200);
  });

  it("rejects terminal state and loses a concurrent race to delivery", async () => {
    const terminal = txFor(true, "Delivered");
    withOrg.mockImplementationOnce((_org, fn) => fn(terminal));
    expect((await PATCH(request("Late paperwork"))).status).toBe(409);
    expect(terminal.load.updateMany).not.toHaveBeenCalled();

    const raced = txFor(true, "Pending", 0);
    withOrg.mockImplementationOnce((_org, fn) => fn(raced));
    expect((await PATCH(request("Road closure"))).status).toBe(409);
    expect(notify).not.toHaveBeenCalled();
  });
});

/**
 * This route had NO idempotency of any kind — no requestId, no ledger, no lock.
 * Every replay moved `delayedAt` forward, appended a duplicate audit row, and
 * (for a TMA actor) sent the operator a second Telegram message. Harmless while
 * the only caller was a foreground PATCH; not harmless once a durable outbox
 * re-sends exactly the requests whose responses were lost.
 */
describe("replaying the same delay", () => {
  it("does NOT move delayedAt forward", async () => {
    const stamped = new Date("2026-08-16T09:00:00.000Z");
    const tx = txFor(true, "Pending", 1, {
      delayReason: "Traffic near I-80",
      delayedAt: stamped,
    });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    const response = await PATCH(request("Traffic near I-80"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      delayReason: "Traffic near I-80",
      delayedAt: stamped.toISOString(),
      replayed: true,
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });

  it("does NOT append a second audit row", async () => {
    const tx = txFor(true, "Pending", 1, {
      delayReason: "Traffic near I-80",
      delayedAt: new Date("2026-08-16T09:00:00.000Z"),
    });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    await PATCH(request("Traffic near I-80"));
    expect(logAction).not.toHaveBeenCalled();
  });

  it("does NOT notify the operator a second time", async () => {
    const tx = txFor(true, "Pending", 1, {
      delayReason: "Traffic near I-80",
      delayedAt: new Date("2026-08-16T09:00:00.000Z"),
    });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    await PATCH(request("Traffic near I-80", true));
    expect(notify).not.toHaveBeenCalled();
  });

  it("absorbs a replayed CLEAR on an already-clear load", async () => {
    const tx = txFor(true, "Pending", 1, { delayReason: null, delayedAt: null });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    const response = await PATCH(request(null, true));
    expect(response.status).toBe(200);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("still applies a DIFFERENT reason on the same load", async () => {
    const tx = txFor(true, "Pending", 1, {
      delayReason: "Traffic near I-80",
      delayedAt: new Date("2026-08-16T09:00:00.000Z"),
    });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    await PATCH(request("Facility closed"));
    expect(tx.load.updateMany).toHaveBeenCalledTimes(1);
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("still applies a CLEAR over a live delay", async () => {
    const tx = txFor(true, "Pending", 1, {
      delayReason: "Traffic near I-80",
      delayedAt: new Date("2026-08-16T09:00:00.000Z"),
    });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    await PATCH(request(null));
    expect(tx.load.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { delayReason: null, delayedAt: null } })
    );
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ changes: expect.objectContaining({
      before: { delayReason: "Traffic near I-80", delayedAt: new Date("2026-08-16T09:00:00Z") },
      after: { delayReason: null, delayedAt: null },
    }) }), expect.anything());
  });

  /**
   * A row carrying a reason but NO timestamp is not a delay anyone reported —
   * it predates the stamping, or a partial write left it. Absorbing it as a
   * replay would leave `delayedAt` null forever, so the same reason must be
   * allowed to re-apply and stamp it.
   */
  it("re-applies when the reason matches but the timestamp is missing", async () => {
    const tx = txFor(true, "Pending", 1, {
      delayReason: "Traffic near I-80",
      delayedAt: null,
    });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    await PATCH(request("Traffic near I-80"));
    expect(tx.load.updateMany).toHaveBeenCalledTimes(1);
  });
});
