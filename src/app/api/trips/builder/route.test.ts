import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readTripBuilderCandidates: vi.fn(),
  buildDriverDayTrip: vi.fn(),
  requireTripWritesEnabledTx: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/builder-read", () => ({ readTripBuilderCandidates: mocks.readTripBuilderCandidates }));
vi.mock("@/lib/trips/builder", () => ({ buildDriverDayTrip: mocks.buildDriverDayTrip }));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: mocks.requireTripWritesEnabledTx,
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1", role: "dispatcher" });
  mocks.withOrg.mockImplementation(async (_orgId: string, run: (tx: object) => unknown) => run({}));
  mocks.readTripBuilderCandidates.mockResolvedValue({ eligibleLoadIds: ["load-1"] });
  mocks.buildDriverDayTrip.mockResolvedValue({
    ok: true,
    receipt: {
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
      status: "Planning",
      version: 0,
      effect: "created",
    },
  });
});

describe("/api/trips/builder", () => {
  it("returns a strictly validated driver-day proposal", async () => {
    const response = await GET(new NextRequest(
      "https://app.example.test/api/trips/builder?driverId=driver-1&pickupDate=2026-02-13&truckId=truck-1"
    ));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.readTripBuilderCandidates).toHaveBeenCalledWith({}, "org-a", {
      driverId: "driver-1",
      pickupDate: "2026-02-13",
      truckId: "truck-1",
    });
  });

  it("refuses invalid dates, duplicate load ids, and unknown fields", async () => {
    const badGet = await GET(new NextRequest(
      "https://app.example.test/api/trips/builder?driverId=driver-1&pickupDate=2026-02-30"
    ));
    const badPost = await POST(new NextRequest("https://app.example.test/api/trips/builder", {
      method: "POST",
      body: JSON.stringify({
        requestId: "request-1",
        driverId: "driver-1",
        pickupDate: "2026-02-13",
        loadIds: ["load-1", "load-1"],
        truckId: null,
        trailerId: null,
        role: "owner",
      }),
    }));
    expect(badGet.status).toBe(400);
    expect(badPost.status).toBe(400);
    expect(mocks.buildDriverDayTrip).not.toHaveBeenCalled();
  });

  it("builds through one tenant transaction and returns the receipt", async () => {
    const body = {
      requestId: "request-1",
      bookedCommitFingerprint: "a".repeat(64),
      driverId: "driver-1",
      pickupDate: "2026-02-13",
      loadIds: ["load-1"],
      truckId: null,
      trailerId: null,
      candidateSelections: [],
    };
    const response = await POST(new NextRequest("https://app.example.test/api/trips/builder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    expect(response.status).toBe(201);
    expect(mocks.buildDriverDayTrip).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ orgId: "org-a" }),
      body
    );
  });

  it("preserves the server role gate", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await GET(new NextRequest(
      "https://app.example.test/api/trips/builder?driverId=driver-1&pickupDate=2026-02-13"
    ));
    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
