import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readTripRouteSourceTx: vi.fn(),
  revalidateTripRouteSourceTx: vi.fn(),
  calculateTripRouteOptimization: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/route-optimization-server", () => ({
  calculateTripRouteOptimization: mocks.calculateTripRouteOptimization,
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

function request(query = "?version=4"): NextRequest {
  return new NextRequest(
    `https://app.example.test/api/trips/trip-1/route-optimize${query}`
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1", role: "dispatcher" });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) =>
    fn({})
  );
  const source = {
    tripId: "trip-1",
    tripVersion: 4,
    sourceFingerprint: "a".repeat(64),
  };
  mocks.readTripRouteSourceTx.mockResolvedValue(source);
  mocks.revalidateTripRouteSourceTx.mockResolvedValue(source);
  mocks.calculateTripRouteOptimization.mockResolvedValue({
    status: "ready",
    tripId: "trip-1",
    tripVersion: 4,
    changed: true,
  });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
});

describe("GET /api/trips/[id]/route-optimize", () => {
  it("returns a no-store preview without writing the Trip", async () => {
    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.checkRateLimit.mock.calls).toEqual([
      ["tripRoute", "org-a", 1],
      ["tripRoute", "org-a:user-1", 1],
      ["tripRoute", "org-a", 1],
      ["tripRoute", "org-a:user-1", 1],
    ]);
    expect(mocks.readTripRouteSourceTx).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-1",
      4
    );
    expect(mocks.calculateTripRouteOptimization).toHaveBeenCalledWith(
      expect.objectContaining({
        tripId: "trip-1",
        tripVersion: 4,
        sourceFingerprint: "a".repeat(64),
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    );
    expect(mocks.revalidateTripRouteSourceTx).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-1",
      expect.objectContaining({ sourceFingerprint: "a".repeat(64) })
    );
  });

  it("returns spend protection before tenant or Mapbox work", async () => {
    mocks.checkRateLimit.mockResolvedValueOnce({ ok: false, retryAfterSeconds: 9 });
    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("9");
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.calculateTripRouteOptimization).not.toHaveBeenCalled();
  });

  it("rejects a preview when the Trip changed during Mapbox work", async () => {
    mocks.revalidateTripRouteSourceTx.mockRejectedValue(new TripRoutePlanError(
      "trip_route_stale",
      "Trip route source changed."
    ));
    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "TRIP_ROUTE_STALE" });
  });

  it("preserves authentication failures", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(401);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("requires an exact safe Trip version before tenant work", async () => {
    const response = await GET(request("?version=9007199254740992"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("returns 404 without Matrix work when the tenant source is absent", async () => {
    mocks.readTripRouteSourceTx.mockResolvedValue(null);

    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(404);
    expect(mocks.calculateTripRouteOptimization).not.toHaveBeenCalled();
  });

  it("maps an impossible safe optimization to an unprocessable preview", async () => {
    mocks.calculateTripRouteOptimization.mockRejectedValue(new TripRoutePlanError(
      "trip_route_optimization_impossible",
      "No safe order exists."
    ));

    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_ROUTE_OPTIMIZATION_IMPOSSIBLE",
    });
  });

  it("fails closed on an unexpected optimization integration error", async () => {
    mocks.calculateTripRouteOptimization.mockRejectedValue(new Error("unexpected"));

    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to suggest a Trip route",
    });
  });
});
