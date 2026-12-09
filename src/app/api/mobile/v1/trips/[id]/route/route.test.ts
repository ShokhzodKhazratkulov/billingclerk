import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireMobileContext: vi.fn(),
  readSource: vi.fn(),
  assignmentCurrent: vi.fn(),
  project: vi.fn(),
  calculate: vi.fn(),
  requestCount: vi.fn(),
  checkRateLimit: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: mocks.requireMobileContext,
}));
vi.mock("@/lib/mobile/trip-route-server", () => ({
  readAssignedMobileTripRouteSource: mocks.readSource,
  mobileTripRouteAssignmentIsCurrent: mocks.assignmentCurrent,
  projectMobileTripRoute: mocks.project,
}));
vi.mock("@/lib/trips/route-plan-server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/trips/route-plan-server")>(
    "@/lib/trips/route-plan-server"
  );
  return { ...actual, calculateTripRoutePlan: mocks.calculate };
});
vi.mock("@/lib/trips/mapbox-navigation-server", () => ({
  mapboxDirectionsRequestCount: mocks.requestCount,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: (result: { retryAfterSeconds: number }) =>
    NextResponse.json(
      { error: "limited" },
      { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds) } }
    ),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import { GET } from "./route";
import { TripRoutePlanError } from "@/lib/trips/route-plan-server";

const driver = {
  orgId: "org-a",
  userId: "user-a",
  email: "driver@example.test",
  role: "driver",
  driverId: "driver-a",
};

function request(query = "?version=7") {
  return new NextRequest(
    `https://app.example.test/api/mobile/v1/trips/trip-a/route${query}`
  );
}

function call(query?: string) {
  return GET(request(query), { params: Promise.resolve({ id: "trip-a" }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireMobileContext.mockResolvedValue(driver);
  mocks.readSource.mockResolvedValue({
    tripId: "trip-a",
    tripVersion: 7,
    points: [{ id: "a" }, { id: "b" }],
  });
  mocks.assignmentCurrent.mockResolvedValue(true);
  mocks.calculate.mockResolvedValue({ status: "ready" });
  mocks.project.mockReturnValue({
    status: "ready",
    tripId: "trip-a",
    tripVersion: 7,
    provider: "mapbox",
    generatedAt: "2026-08-23T12:00:00.000Z",
    lines: [{
      id: "a:b",
      fromPointId: "a",
      toPointId: "b",
      coordinates: [[-90, 40], [-89, 40]],
    }],
  });
  mocks.requestCount.mockReturnValue(1);
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
});

describe("GET /api/mobile/v1/trips/[id]/route", () => {
  it("preserves authentication failure and private no-store", async () => {
    mocks.requireMobileContext.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await call();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.readSource).not.toHaveBeenCalled();
  });

  it("refuses an office role rather than widening to tenant route access", async () => {
    mocks.requireMobileContext.mockResolvedValue({
      ...driver,
      role: "dispatcher",
      driverId: null,
    });
    const response = await call();
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.readSource).not.toHaveBeenCalled();
  });

  it("requires a nonnegative exact version before spend or tenant work", async () => {
    for (const query of ["", "?version=-1", "?version=7.5", "?version=wat"]) {
      const response = await call(query);
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.readSource).not.toHaveBeenCalled();
  });

  it("returns only exact assigned-driver geometry with no token or economics", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.readSource).toHaveBeenCalledWith({
      orgId: "org-a",
      driverId: "driver-a",
      tripId: "trip-a",
      expectedVersion: 7,
    });
    expect(mocks.calculate).toHaveBeenCalledWith(
      expect.objectContaining({ tripId: "trip-a", tripVersion: 7 }),
      expect.any(Function),
      expect.any(AbortSignal)
    );
    expect(mocks.assignmentCurrent).toHaveBeenCalledWith({
      orgId: "org-a",
      driverId: "driver-a",
      tripId: "trip-a",
      expectedVersion: 7,
    });
    const raw = JSON.stringify(await response.json());
    expect(raw).toContain('"provider":"mapbox"');
    expect(raw).not.toMatch(/economics|publicToken|access_token|pk\./);
  });

  it("returns 404 without provider work for another tenant or driver", async () => {
    mocks.readSource.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.calculate).not.toHaveBeenCalled();
  });

  it("returns a bounded missing-coordinate result for native pin/rail fallback", async () => {
    mocks.calculate.mockResolvedValue({ status: "incomplete" });
    mocks.project.mockReturnValue({
      status: "incomplete",
      tripId: "trip-a",
      tripVersion: 7,
      reason: "coordinates_missing",
      missingPointIds: ["stop-b"],
    });
    const response = await call();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "incomplete",
      tripId: "trip-a",
      tripVersion: 7,
      reason: "coordinates_missing",
      missingPointIds: ["stop-b"],
    });
  });

  it("refuses geometry if the Trip version, status, or assignment changes mid-provider", async () => {
    mocks.assignmentCurrent.mockResolvedValue(false);
    const response = await call();
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_ROUTE_STALE",
    });
  });

  it("fails closed on provider failure without leaking provider detail", async () => {
    mocks.calculate.mockRejectedValue(
      new TripRoutePlanError("mapbox_failed", "private provider detail")
    );
    const response = await call();
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      code: "MAPBOX_FAILED",
    });
    expect(mocks.assignmentCurrent).not.toHaveBeenCalled();
  });
});
