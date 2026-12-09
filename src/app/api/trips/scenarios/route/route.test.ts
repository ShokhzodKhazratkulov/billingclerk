import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => {
  class TripScenarioSourceError extends Error {
    constructor(
      readonly code: string,
      message: string,
      readonly details?: unknown
    ) {
      super(message);
      this.name = "TripScenarioSourceError";
    }
  }
  class TripRoutePlanError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
      this.name = "TripRoutePlanError";
    }
  }
  return {
    requireRole: vi.fn(),
    withOrg: vi.fn(),
    checkRateLimit: vi.fn(),
    readSource: vi.fn(),
    providerCost: vi.fn(),
    calculate: vi.fn(),
    previewCurrent: vi.fn(),
    captureError: vi.fn(),
    TripScenarioSourceError,
    TripRoutePlanError,
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: (result: { retryAfterSeconds: number }) =>
    NextResponse.json(
      { error: "limited" },
      { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds) } }
    ),
}));
vi.mock("@/lib/trips/scenario-route-server", () => ({
  readTripScenarioRouteSourceTx: mocks.readSource,
  tripScenarioRouteProviderRequestCost: mocks.providerCost,
  calculateTripScenarioRoute: mocks.calculate,
}));
vi.mock("@/lib/trips/scenario-server", () => ({
  previewTripScenario: mocks.previewCurrent,
  TripScenarioSourceError: mocks.TripScenarioSourceError,
}));
vi.mock("@/lib/trips/route-plan-server", () => ({
  TripRoutePlanError: mocks.TripRoutePlanError,
}));
vi.mock("@/lib/trips/route-api-server", () => ({
  tripRouteErrorResponse: (error: { code: string; message: string }) =>
    NextResponse.json(
      { error: error.message, code: error.code.toUpperCase() },
      { status: error.code === "mapbox_not_configured" ? 503 : 502 }
    ),
}));

import { POST } from "./route";

const FINGERPRINT = "a".repeat(64);
const SCENARIO = {
  driverId: "driver-1",
  pickupDate: "2026-08-24",
  truckId: null,
  trailerId: null,
  loadIds: ["load-1"],
  candidates: [],
};
const BODY = { scenarioFingerprint: FINGERPRINT, scenario: SCENARIO };

function request(body: unknown = BODY): NextRequest {
  return new NextRequest("https://app.example.test/api/trips/scenarios/route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({
    orgId: "org-a",
    userId: "user-1",
    role: "dispatcher",
  });
  mocks.withOrg.mockImplementation(
    async (_orgId: string, run: (tx: object) => unknown) => run({})
  );
  mocks.readSource.mockResolvedValue({
    preview: { scenarioFingerprint: FINGERPRINT },
  });
  mocks.previewCurrent.mockResolvedValue({ scenarioFingerprint: FINGERPRINT });
  mocks.providerCost.mockReturnValue(2);
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.calculate.mockResolvedValue({
    scenarioFingerprint: FINGERPRINT,
    scenario: { status: "ready" },
  });
});

describe("POST /api/trips/scenarios/route", () => {
  it("charges exact paid cost to org and actor, then rechecks the source fingerprint", async () => {
    mocks.providerCost.mockReturnValue(4);
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.checkRateLimit.mock.calls).toEqual([
      ["tripRoute", "org-a", 4],
      ["tripRoute", "org-a:user-1", 4],
    ]);
    expect(mocks.withOrg).toHaveBeenCalledTimes(2);
    expect(mocks.withOrg).toHaveBeenNthCalledWith(
      1,
      "org-a",
      expect.any(Function),
      { isolationLevel: "RepeatableRead" }
    );
    expect(mocks.calculate).toHaveBeenCalledWith(
      expect.objectContaining({ preview: { scenarioFingerprint: FINGERPRINT } }),
      expect.any(Function),
      expect.any(AbortSignal)
    );
    expect(mocks.previewCurrent).toHaveBeenCalledWith(
      {},
      "org-a",
      SCENARIO,
      { userId: "user-1" }
    );
  });

  it("does not consume a limiter unit or re-read for a zero-spend incomplete route", async () => {
    mocks.providerCost.mockReturnValue(0);
    mocks.calculate.mockResolvedValue({
      scenarioFingerprint: FINGERPRINT,
      scenario: { status: "incomplete", reason: "coordinates_missing" },
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.withOrg).toHaveBeenCalledTimes(1);
    expect(mocks.previewCurrent).not.toHaveBeenCalled();
  });

  it("rejects a stale preview before limiter or Mapbox work", async () => {
    mocks.readSource.mockResolvedValue({
      preview: { scenarioFingerprint: "b".repeat(64) },
    });

    const response = await POST(request());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_SCENARIO_STALE",
    });
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.calculate).not.toHaveBeenCalled();
  });

  it("refuses a result when tenant source facts changed during paid routing", async () => {
    mocks.previewCurrent.mockResolvedValue({
      scenarioFingerprint: "c".repeat(64),
    });

    const response = await POST(request());

    expect(response.status).toBe(409);
    expect(mocks.calculate).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_SCENARIO_STALE",
    });
  });

  it("strictly rejects caller-supplied tenant fields before any tenant read", async () => {
    const response = await POST(request({
      ...BODY,
      scenario: { ...SCENARIO, orgId: "org-b" },
    }));

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("fails closed on an unavailable or cross-organization selected source", async () => {
    mocks.readSource.mockRejectedValue(
      new mocks.TripScenarioSourceError(
        "selected_load_invalid",
        "A selected load is no longer eligible for this driver-day."
      )
    );

    const response = await POST(request());

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      code: "TRIP_SCENARIO_SELECTED_LOAD_INVALID",
    });
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.calculate).not.toHaveBeenCalled();
  });

  it("stops before provider work when either exact paid budget is exhausted", async () => {
    mocks.checkRateLimit
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, retryAfterSeconds: 9 });

    const response = await POST(request());

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("9");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.calculate).not.toHaveBeenCalled();
  });

  it("maps Mapbox configuration failures without exposing cacheable details", async () => {
    mocks.calculate.mockRejectedValue(
      new mocks.TripRoutePlanError(
        "mapbox_not_configured",
        "Mapbox routing is not configured for this environment."
      )
    );

    const response = await POST(request());

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      code: "MAPBOX_NOT_CONFIGURED",
    });
  });

  it("preserves the role gate before parsing, tenant reads, or spend", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });
});
