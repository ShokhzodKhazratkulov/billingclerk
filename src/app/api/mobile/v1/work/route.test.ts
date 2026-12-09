import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireMobileContext = vi.fn();
const readMobileTripWork = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) =>
    requireMobileContext(...args),
}));
vi.mock("@/lib/mobile/trip-work-server", () => ({
  readMobileTripWork: (...args: unknown[]) => readMobileTripWork(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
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
  readMobileTripWork.mockResolvedValue({ directLoads: [], trips: [] });
});

describe("GET /api/mobile/v1/work", () => {
  async function expectPrivateNoStore(response: Response) {
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  }

  it("short-circuits on mobile authentication failure", async () => {
    requireMobileContext.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await GET();

    expect(response.status).toBe(401);
    await expectPrivateNoStore(response);
    expect(readMobileTripWork).not.toHaveBeenCalled();
  });

  it("refuses office roles instead of widening a missing driver id to the org", async () => {
    requireMobileContext.mockResolvedValue({
      ...driverContext,
      role: "dispatcher",
      driverId: null,
    });

    const response = await GET();

    expect(response.status).toBe(403);
    await expectPrivateNoStore(response);
    await expect(response.json()).resolves.toEqual({
      error: "Driver work access is required",
    });
    expect(readMobileTripWork).not.toHaveBeenCalled();
  });

  it("reads only the authenticated driver's organization and driver id", async () => {
    readMobileTripWork.mockResolvedValue({
      directLoads: [{ id: "direct-1" }],
      trips: [{ id: "trip-1" }],
    });

    const response = await GET();

    expect(response.status).toBe(200);
    await expectPrivateNoStore(response);
    expect(readMobileTripWork).toHaveBeenCalledWith({
      orgId: "org-1",
      driverId: "driver-1",
    });
    await expect(response.json()).resolves.toEqual({
      directLoads: [{ id: "direct-1" }],
      trips: [{ id: "trip-1" }],
    });
  });

  it("captures unexpected failures without exposing database detail", async () => {
    const error = new Error("database detail");
    readMobileTripWork.mockRejectedValue(error);

    const response = await GET();

    expect(response.status).toBe(500);
    await expectPrivateNoStore(response);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to load your current work",
    });
    expect(captureError).toHaveBeenCalledWith(error, {
      scope: "api.mobile.work.GET",
      extra: { orgId: "org-1" },
    });
  });
});
