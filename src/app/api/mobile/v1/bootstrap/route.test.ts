import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMobileContext = vi.fn();
const userFindUnique = vi.fn();
const organizationFindFirst = vi.fn();
const driverFindFirst = vi.fn();
const withOrg = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/db", () => ({
  default: { user: { findUnique: (...args: unknown[]) => userFindUnique(...args) } },
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import { GET } from "./route";

const driverContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(driverContext);
  userFindUnique.mockResolvedValue({
    name: "Old account name",
    email: "driver@example.com",
    image: null,
  });
  organizationFindFirst.mockResolvedValue({ name: "Carrier" });
  driverFindFirst.mockResolvedValue({
    name: "Canonical Driver",
    availabilityStatus: "Available",
    availabilityNote: null,
    availabilityUpdatedAt: null,
  });
  withOrg.mockImplementation((_orgId, callback) =>
    callback({
      organization: { findFirst: organizationFindFirst },
      driver: { findFirst: driverFindFirst },
    })
  );
});

describe("GET /api/mobile/v1/bootstrap", () => {
  it("uses the linked Driver name as the native driver's operational identity", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        user: expect.objectContaining({
          name: "Canonical Driver",
          email: "driver@example.com",
        }),
        driverId: "driver-1",
      })
    );
    expect(driverFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "driver-1", orgId: "org-1", status: "Active" },
        select: expect.objectContaining({ name: true }),
      })
    );
  });

  it("keeps the account name for an office role", async () => {
    requireMobileContext.mockResolvedValue({
      ...driverContext,
      role: "dispatcher",
      driverId: null,
    });

    const response = await GET();

    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        user: expect.objectContaining({ name: "Old account name" }),
      })
    );
    expect(driverFindFirst).not.toHaveBeenCalled();
  });

  it("fails closed instead of falling back to the account name when the Driver row disappears", async () => {
    driverFindFirst.mockResolvedValue(null);

    const response = await GET();

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Your driver profile is not linked to this account. Ask an administrator for help.",
    });
  });
});
