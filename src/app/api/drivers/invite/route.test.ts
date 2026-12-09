import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * Driver TMA (S1) — POST/GET/DELETE /api/drivers/invite.
 * requireRole is mocked to a fixed admin session (the route logic under test is
 * the mint/rotate/status/disconnect behavior, not the session plumbing). withOrg
 * runs its callback against a controllable tx so the in-org driver verification
 * is drivable. The RLS-exempt token/telegramUser tables are bare-prisma mocks.
 */
const session = { orgId: "orgA", role: "admin", email: "admin@tenant.com", userId: "u1" };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

// withOrg → runs the callback with a tx whose driver.findFirst is drivable.
const driverFindFirst = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) =>
    fn({ driver: { findFirst: (...a: unknown[]) => driverFindFirst(...a) } })
  ),
}));

const invUpdateMany = vi.fn();
const invCreate = vi.fn();
const invFindFirst = vi.fn();
const tuFindFirst = vi.fn();
const tuDeleteMany = vi.fn();
vi.mock("@/lib/db", () => ({
  default: {
    driverInviteToken: {
      updateMany: (...a: unknown[]) => invUpdateMany(...a),
      create: (...a: unknown[]) => invCreate(...a),
      findFirst: (...a: unknown[]) => invFindFirst(...a),
    },
    telegramUser: {
      findFirst: (...a: unknown[]) => tuFindFirst(...a),
      deleteMany: (...a: unknown[]) => tuDeleteMany(...a),
    },
  },
}));

import { NextRequest } from "next/server";
import { POST, GET, DELETE } from "./route";

function post(body: unknown) {
  return new NextRequest("http://x/api/drivers/invite", { method: "POST", body: JSON.stringify(body) });
}
function get(driverId: string) {
  return new NextRequest(`http://x/api/drivers/invite?driverId=${driverId}`);
}
function del(driverId: string) {
  return new NextRequest(`http://x/api/drivers/invite?driverId=${driverId}`, { method: "DELETE" });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("TELEGRAM_DRIVER_BOT_USERNAME", "drivercopilot_bot");
  driverFindFirst.mockResolvedValue({ name: "Jane Driver" }); // in-org by default
  invUpdateMany.mockResolvedValue({ count: 0 });
  invCreate.mockResolvedValue({});
});

describe("POST /api/drivers/invite — mint", () => {
  it("mints a t.me deep link of the exact shape", async () => {
    const res = await POST(post({ driverId: "drvA" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toMatch(/^https:\/\/t\.me\/drivercopilot_bot\?start=drv_[A-Za-z0-9_-]{20,}$/);
    expect(invCreate).toHaveBeenCalledOnce();
  });

  it("rotate: revokes prior unaccepted invites (expire-now) before minting the new one", async () => {
    await POST(post({ driverId: "drvA" }));
    expect(invUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ orgId: "orgA", driverId: "drvA", acceptedAt: null }),
        data: { expiresAt: expect.any(Date) },
      })
    );
  });

  it("503 when TELEGRAM_DRIVER_BOT_USERNAME is unset (no broken link), no mint", async () => {
    vi.stubEnv("TELEGRAM_DRIVER_BOT_USERNAME", "");
    const res = await POST(post({ driverId: "drvA" }));
    expect(res.status).toBe(503);
    expect(invCreate).not.toHaveBeenCalled();
  });

  it("404 when the driver isn't in the caller's org (withOrg verify returns null)", async () => {
    driverFindFirst.mockResolvedValue(null);
    const res = await POST(post({ driverId: "notMine" }));
    expect(res.status).toBe(404);
    expect(invCreate).not.toHaveBeenCalled();
  });

  it("400 when driverId is missing", async () => {
    const res = await POST(post({}));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/drivers/invite — status", () => {
  it("connected when a driver-role TelegramUser row exists", async () => {
    tuFindFirst.mockResolvedValue({ label: "Jane Driver" });
    const res = await GET(get("drvA"));
    expect(await res.json()).toEqual({ status: "connected", telegramLabel: "Jane Driver" });
  });

  it("invited when no link but an open invite exists", async () => {
    tuFindFirst.mockResolvedValue(null);
    invFindFirst.mockResolvedValue({ id: "inv1" });
    const res = await GET(get("drvA"));
    expect(await res.json()).toEqual({ status: "invited" });
  });

  it("none when neither a link nor an open invite exists", async () => {
    tuFindFirst.mockResolvedValue(null);
    invFindFirst.mockResolvedValue(null);
    const res = await GET(get("drvA"));
    expect(await res.json()).toEqual({ status: "none" });
  });
});

describe("DELETE /api/drivers/invite — disconnect", () => {
  it("unlinks the Telegram account(s) and expires open invites", async () => {
    tuDeleteMany.mockResolvedValue({ count: 1 });
    invUpdateMany.mockResolvedValue({ count: 2 });
    const res = await DELETE(del("drvA"));
    expect(res.status).toBe(200);
    expect(tuDeleteMany).toHaveBeenCalledWith({ where: { orgId: "orgA", driverId: "drvA", role: "driver" } });
    expect(invUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ orgId: "orgA", driverId: "drvA", acceptedAt: null }) })
    );
    expect(await res.json()).toMatchObject({ success: true, unlinked: 1 });
  });
});
