import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readTripRouteSourceTx: vi.fn(),
  revalidateTripRouteSourceTx: vi.fn(),
  calculateTripRoutePlan: vi.fn(),
  checkRateLimit: vi.fn(),
  mapboxDirectionsRequestCount: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/mapbox-navigation-server", () => ({
  mapboxDirectionsRequestCount: mocks.mapboxDirectionsRequestCount,
}));
vi.mock("@/lib/trips/route-plan-server", () => {
  class TripRoutePlanError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
    }
  }
  return {
    TripRoutePlanError,
    readTripRouteSourceTx: mocks.readTripRouteSourceTx,
    revalidateTripRouteSourceTx: mocks.revalidateTripRouteSourceTx,
    calculateTripRoutePlan: mocks.calculateTripRoutePlan,
  };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: (result: { retryAfterSeconds: number }) =>
    NextResponse.json({ error: "limited" }, {
      status: 429,
      headers: { "Retry-After": String(result.retryAfterSeconds) },
    }),
}));

import { GET } from "./route";
import { TripRoutePlanError } from "@/lib/trips/route-plan-server";

function request(query = ""): NextRequest {
  return new NextRequest(
    `https://app.example.test/api/trips/trip-1/route-plan${query}`
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({
    orgId: "org-a",
    userId: "user-1",
    role: "dispatcher",
  });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) =>
    fn({})
  );
  const source = {
    tripId: "trip-1",
    tripVersion: 7,
    sourceFingerprint: "a".repeat(64),
    points: [{ id: "point-1" }, { id: "point-2" }],
  };
  mocks.readTripRouteSourceTx.mockResolvedValue(source);
  mocks.revalidateTripRouteSourceTx.mockResolvedValue(source);
  mocks.mapboxDirectionsRequestCount.mockReturnValue(1);
  mocks.calculateTripRoutePlan.mockResolvedValue({
    status: "ready",
    tripId: "trip-1",
    tripVersion: 7,
  });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
});

describe("GET /api/trips/[id]/route-plan", () => {
  it("requires an exact Trip version before any tenant read", async () => {
    const response = await GET(
      request(),
      { params: Promise.resolve({ id: "trip-1" }) }
    );

    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("returns an authenticated tenant-scoped, no-store route plan", async () => {
    const response = await GET(
      request("?version=7"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.readTripRouteSourceTx).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-1",
      7
    );
    expect(mocks.calculateTripRoutePlan).toHaveBeenCalledWith(
      expect.objectContaining({ tripId: "trip-1", tripVersion: 7 }),
      expect.any(Function),
      expect.any(AbortSignal)
    );
    expect(mocks.checkRateLimit.mock.calls).toEqual([
      ["tripRoute", "org-a", 1],
      ["tripRoute", "org-a:user-1", 1],
    ]);
    expect(mocks.readTripRouteSourceTx).toHaveBeenCalledTimes(1);
    expect(mocks.revalidateTripRouteSourceTx).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-1",
      expect.objectContaining({ sourceFingerprint: "a".repeat(64) })
    );
  });

  it("returns spend protection before tenant or Mapbox work", async () => {
    mocks.checkRateLimit.mockResolvedValueOnce({ ok: false, retryAfterSeconds: 12 });
    const response = await GET(
      request("?version=7"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.calculateTripRoutePlan).not.toHaveBeenCalled();
  });

  it("charges every paid Directions chunk to both org and actor budgets", async () => {
    mocks.mapboxDirectionsRequestCount.mockReturnValue(4);

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(200);
    expect(mocks.checkRateLimit.mock.calls).toEqual([
      ["tripRoute", "org-a", 1],
      ["tripRoute", "org-a:user-1", 1],
      ["tripRoute", "org-a", 3],
      ["tripRoute", "org-a:user-1", 3],
    ]);
  });

  it("stops before provider work when a weighted budget is exhausted", async () => {
    mocks.mapboxDirectionsRequestCount.mockReturnValue(4);
    mocks.checkRateLimit
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, retryAfterSeconds: 8 });

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(429);
    expect(mocks.calculateTripRoutePlan).not.toHaveBeenCalled();
  });

  it("maps an oversized route to an unprocessable response before Mapbox", async () => {
    mocks.mapboxDirectionsRequestCount.mockImplementation(() => {
      throw new TripRoutePlanError(
        "trip_route_too_large",
        "Trip routes currently support up to 250 points."
      );
    });

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(422);
    expect(mocks.calculateTripRoutePlan).not.toHaveBeenCalled();
  });

  it("refuses a route calculated for a Trip that changed mid-request", async () => {
    mocks.revalidateTripRouteSourceTx.mockRejectedValue(
      new TripRoutePlanError(
        "trip_route_stale",
        "This Trip's route or economics changed while its route was loading."
      )
    );
    const response = await GET(
      request("?version=7"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "TRIP_ROUTE_STALE" });
  });

  it("preserves authentication failures", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await GET(
      request("?version=7"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );

    expect(response.status).toBe(401);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("returns 404 without provider work when the tenant source is absent", async () => {
    mocks.readTripRouteSourceTx.mockResolvedValue(null);

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(404);
    expect(mocks.calculateTripRoutePlan).not.toHaveBeenCalled();
  });

  it("returns 404 when the Trip disappears during provider work", async () => {
    mocks.revalidateTripRouteSourceTx.mockResolvedValue(null);

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(404);
  });

  it("maps a missing Mapbox configuration to a service-unavailable contract", async () => {
    mocks.calculateTripRoutePlan.mockRejectedValue(new TripRoutePlanError(
      "mapbox_not_configured",
      "Mapbox routing is not configured for this environment."
    ));

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "MAPBOX_NOT_CONFIGURED",
    });
  });

  it("maps a rejected Mapbox credential to a non-retryable service contract", async () => {
    mocks.calculateTripRoutePlan.mockRejectedValue(new TripRoutePlanError(
      "mapbox_token_rejected",
      "Mapbox rejected the configured routing token."
    ));

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "MAPBOX_TOKEN_REJECTED",
    });
  });

  it("fails closed on an unexpected provider integration error", async () => {
    mocks.calculateTripRoutePlan.mockRejectedValue(new Error("unexpected"));

    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to calculate Trip route",
    });
  });
});
