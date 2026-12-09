import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readSource: vi.fn(),
  prepare: vi.fn(),
  calculate: vi.fn(),
  checkRateLimit: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/opportunity-source-server", () => ({
  readTripOpportunitySourceTx: mocks.readSource,
}));
vi.mock("@/lib/trips/opportunity-server", () => ({
  prepareTripOpportunityEvaluation: mocks.prepare,
  calculateTripOpportunityEvaluation: mocks.calculate,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: (result: { retryAfterSeconds: number }) =>
    NextResponse.json({ error: "limited" }, {
      status: 429,
      headers: { "Retry-After": String(result.retryAfterSeconds) },
    }),
}));
vi.mock("@/lib/trips/route-plan-server", () => {
  class TripRoutePlanError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
    }
  }
  return { TripRoutePlanError };
});
vi.mock("@/lib/trips/route-api-server", () => ({
  tripRouteErrorResponse: (error: { code: string; message: string }) =>
    NextResponse.json({ error: error.message, code: error.code.toUpperCase() }, { status: 502 }),
}));

import { GET } from "./route";

const fingerprint = "a".repeat(64);
const source = {
  tripId: "trip-1",
  tripVersion: 7,
  sourceFingerprint: fingerprint,
};
const prepared = {
  source,
  providerRequestCount: 4,
  preparation: { eligibleCount: 1, excluded: [], prepared: [] },
  shortlisted: [],
};
const result = {
  status: "ready",
  tripId: "trip-1",
  tripVersion: 7,
  sourceFingerprint: fingerprint,
  opportunities: [],
};

function request(query = "", signal?: AbortSignal): NextRequest {
  return new NextRequest(
    `https://app.example.test/api/trips/trip-1/opportunities${query}`,
    signal ? { signal } : undefined
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({
    orgId: "org-a",
    userId: "user-1",
    role: "dispatcher",
  });
  mocks.withOrg.mockImplementation(async (
    _orgId: string,
    callback: (tx: object) => unknown
  ) => callback({}));
  mocks.readSource.mockResolvedValue(source);
  mocks.prepare.mockReturnValue(prepared);
  mocks.calculate.mockResolvedValue(result);
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
});

describe("GET /api/trips/[id]/opportunities", () => {
  it("requires a valid version before tenant reads", async () => {
    const response = await GET(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("is admin/dispatcher-only, tenant-scoped, repeatable-read, and private", async () => {
    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.readSource).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "org-a",
      "trip-1",
      7
    );
    expect(mocks.withOrg).toHaveBeenCalledTimes(2);
    expect(mocks.withOrg.mock.calls.every((call) =>
      call[2]?.isolationLevel === "RepeatableRead"
    )).toBe(true);
  });

  it("charges every exact Mapbox request to both org and actor budgets", async () => {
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

  it("returns 404 without provider work for a cross-org or absent Trip", async () => {
    mocks.readSource.mockResolvedValue(null);
    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-foreign" }),
    });

    expect(response.status).toBe(404);
    expect(mocks.calculate).not.toHaveBeenCalled();
  });

  it("rejects a stale client fingerprint before spending on Mapbox", async () => {
    const response = await GET(
      request(`?version=7&fingerprint=${"b".repeat(64)}`),
      { params: Promise.resolve({ id: "trip-1" }) }
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_OPPORTUNITIES_STALE",
    });
    expect(mocks.calculate).not.toHaveBeenCalled();
  });

  it("refuses a source that changes during paid route comparison", async () => {
    mocks.readSource
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce({ ...source, sourceFingerprint: "c".repeat(64) });
    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_OPPORTUNITIES_STALE",
    });
  });

  it("hard-refuses resource/workflow blockers without provider work", async () => {
    mocks.prepare.mockReturnValue({
      status: "unavailable",
      blockers: [{ code: "resource_conflict", message: "Truck unavailable" }],
    });
    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "unavailable",
      blockers: [{ code: "resource_conflict", message: "Truck unavailable" }],
    });
    expect(mocks.calculate).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(2);
  });

  it("passes request cancellation through the paid route calculation", async () => {
    const controller = new AbortController();
    controller.abort();
    await GET(request("?version=7", controller.signal), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    const passedSignal = mocks.calculate.mock.calls[0]?.[2] as AbortSignal;
    expect(passedSignal).toBeInstanceOf(AbortSignal);
    expect(passedSignal.aborted).toBe(true);
  });

  it("preserves auth failures and never consumes paid capacity", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await GET(request("?version=7"), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
