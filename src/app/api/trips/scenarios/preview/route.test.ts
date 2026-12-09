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
  return {
    requireRole: vi.fn(),
    withOrg: vi.fn(),
    previewTripScenario: vi.fn(),
    captureError: vi.fn(),
    TripScenarioSourceError,
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/trips/scenario-server", () => ({
  previewTripScenario: mocks.previewTripScenario,
  TripScenarioSourceError: mocks.TripScenarioSourceError,
}));

import { POST } from "./route";

const BODY = {
  driverId: "driver-1",
  pickupDate: "2026-08-24",
  truckId: null,
  trailerId: null,
  loadIds: ["load-1"],
  candidates: [],
};

function request(body: unknown): NextRequest {
  return new NextRequest("https://app.example.test/api/trips/scenarios/preview", {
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
  mocks.previewTripScenario.mockResolvedValue({
    scenarioFingerprint: "a".repeat(64),
    persistence: { bookedLoadIds: ["load-1"], candidatesAreEphemeral: true },
  });
});

describe("POST /api/trips/scenarios/preview", () => {
  it("previews through a repeatable-read tenant transaction", async () => {
    const response = await POST(request(BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.withOrg).toHaveBeenCalledWith(
      "org-a",
      expect.any(Function),
      { isolationLevel: "RepeatableRead" }
    );
    expect(mocks.previewTripScenario).toHaveBeenCalledWith(
      {},
      "org-a",
      BODY,
      { userId: "user-1" }
    );
  });

  it("rejects malformed or caller-supplied tenant fields before opening a transaction", async () => {
    const response = await POST(request({ ...BODY, orgId: "org-b" }));

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.previewTripScenario).not.toHaveBeenCalled();
  });

  it("preserves the role gate before parsing or tenant reads", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );

    const response = await POST(request(BODY));

    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("returns a typed fail-closed source conflict without leaking an internal error", async () => {
    mocks.previewTripScenario.mockRejectedValue(
      new mocks.TripScenarioSourceError(
        "selected_load_invalid",
        "A selected load is no longer eligible for this driver-day.",
        { loads: [{ id: "load-1", reason: "already_in_trip" }] }
      )
    );

    const response = await POST(request(BODY));

    expect(response.status).toBe(422);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "A selected load is no longer eligible for this driver-day.",
      code: "TRIP_SCENARIO_SELECTED_LOAD_INVALID",
      details: { loads: [{ id: "load-1", reason: "already_in_trip" }] },
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("captures unexpected failures and returns a generic private response", async () => {
    const failure = new Error("database detail");
    mocks.previewTripScenario.mockRejectedValue(failure);

    const response = await POST(request(BODY));

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "Failed to preview the Trip scenario",
    });
    expect(mocks.captureError).toHaveBeenCalledWith(failure, {
      scope: "api.trips.scenarios.preview.POST",
    });
  });
});
