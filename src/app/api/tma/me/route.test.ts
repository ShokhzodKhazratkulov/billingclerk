import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireTma = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-tma", () => ({ requireTma: (...args: unknown[]) => requireTma(...args) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import { GET } from "./route";

function req(): { headers: { get: () => null } } {
  return { headers: { get: () => null } };
}

describe("GET /api/tma/me", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  beforeEach(() => {
    requireTma.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "driver-1", telegramId: "42" });
  });

  it("passes through TMA auth failures", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));

    const res = await GET(req() as never);
    expect(res.status).toBe(401);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("returns org and linked driver name for a driver", async () => {
    const tx = {
      organization: { findFirst: vi.fn().mockResolvedValue({ id: "org_1", name: "Atlas Transport" }) },
      driver: { findFirst: vi.fn().mockResolvedValue({ id: "driver-1", name: "Jordan Miles" }) },
    };

    withOrg.mockImplementation((orgId: string, run: (x: unknown) => Promise<unknown>) => {
      expect(orgId).toBe("org_1");
      return run(tx);
    });

    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      role: "driver",
      driverName: "Jordan Miles",
      orgName: "Atlas Transport",
    });
    expect(tx.organization.findFirst).toHaveBeenCalledWith({ where: { id: "org_1" }, select: { name: true } });
    expect(tx.driver.findFirst).toHaveBeenCalledWith({
      where: { id: "driver-1", orgId: "org_1" },
      select: { name: true },
    });
  });

  it("returns owner role with null driverName when no driverId", async () => {
    requireTma.mockResolvedValue({ orgId: "org_1", role: "owner", driverId: null, telegramId: "99" });
    const tx = {
      organization: { findFirst: vi.fn().mockResolvedValue({ name: "Metro Haulers" }) },
      driver: { findFirst: vi.fn() },
    };

    withOrg.mockImplementation((_orgId: string, run: (x: unknown) => Promise<unknown>) => run(tx));

    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role: "owner", driverName: null, orgName: "Metro Haulers" });
    expect(tx.driver.findFirst).not.toHaveBeenCalled();
  });

  it("returns 500 with captured error when read fails", async () => {
    const error = new Error("db down");
    withOrg.mockRejectedValue(error);

    const res = await GET(req() as never);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to load profile" });
    expect(captureError).toHaveBeenCalledWith(error, expect.objectContaining({ scope: "api.tma.me.GET" }));
  });
});
