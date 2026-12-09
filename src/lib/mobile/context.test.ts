import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireMemberSession = vi.fn();
const withOrg = vi.fn();

vi.mock("@/lib/require-auth", () => ({
  requireMemberSession: (...args: unknown[]) => requireMemberSession(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import { requireMobileContext } from "./context";

const driverSession = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireMemberSession.mockResolvedValue(driverSession);
});

describe("requireMobileContext", () => {
  it("uses the explicit driver bound to this user's organization membership", async () => {
    const findUnique = vi.fn(async () => ({
      role: "driver",
      status: "active",
      driverId: "driver-1",
      driver: { id: "driver-1", status: "Active" },
    }));
    withOrg.mockImplementation((_orgId, callback) =>
      callback({ userOrganization: { findUnique } })
    );

    await expect(requireMobileContext()).resolves.toEqual({
      ...driverSession,
      role: "driver",
      driverId: "driver-1",
    });
    expect(findUnique).toHaveBeenCalledWith({
      where: { userId_orgId: { userId: "user-1", orgId: "org-1" } },
      select: {
        role: true,
        status: true,
        driverId: true,
        driver: { select: { id: true, status: true } },
      },
    });
  });

  it.each([
    { membership: null },
    { membership: { role: "driver", status: "active", driverId: null, driver: null } },
    {
      membership: {
        role: "driver",
        status: "active",
        driverId: "driver-1",
        driver: { id: "driver-2", status: "Active" },
      },
    },
    {
      membership: {
        role: "driver",
        status: "active",
        driverId: "driver-1",
        driver: { id: "driver-1", status: "Inactive" },
      },
    },
  ])(
    "fails closed when the explicit tenant mapping is absent or invalid",
    async ({ membership }) => {
      withOrg.mockImplementation((_orgId, callback) =>
        callback({ userOrganization: { findUnique: vi.fn(async () => membership) } })
      );

      const result = await requireMobileContext();
      expect(result).toBeInstanceOf(NextResponse);
      expect((result as NextResponse).status).toBe(403);
    }
  );

  it("does not query the driver table for an office role", async () => {
    requireMemberSession.mockResolvedValue({ ...driverSession, role: "accountant" });

    await expect(requireMobileContext()).resolves.toEqual({
      ...driverSession,
      role: "accountant",
      driverId: null,
    });
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("fails closed for an unknown membership role", async () => {
    requireMemberSession.mockResolvedValue({ ...driverSession, role: "legacy-superuser" });

    const result = await requireMobileContext();
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });
});
