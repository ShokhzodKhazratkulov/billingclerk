import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readTripList: vi.fn(),
  createTripFromWire: vi.fn(),
  requireTripWritesEnabledTx: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/read", () => ({ readTripList: mocks.readTripList }));
vi.mock("@/lib/trips/create", () => ({ createTripFromWire: mocks.createTripFromWire }));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: mocks.requireTripWritesEnabledTx,
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
  TripDriverPayDisabledError: class TripDriverPayDisabledError extends Error {},
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1", role: "dispatcher" });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({}));
  mocks.readTripList.mockResolvedValue([{ id: "trip-1" }]);
  mocks.createTripFromWire.mockResolvedValue({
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

describe("GET /api/trips", () => {
  it("authenticates, validates filters and returns the Trip array", async () => {
    const request = new NextRequest(
      "https://app.example.test/api/trips?status=Planning&driverId=driver-1&plannedFrom=2026-08-21T00%3A00%3A00.000Z"
    );
    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual([{ id: "trip-1" }]);
    expect(mocks.readTripList).toHaveBeenCalledWith({}, "org-a", {
      status: "Planning",
      driverId: "driver-1",
      plannedFrom: "2026-08-21T00:00:00.000Z",
    });
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
  });

  it("creates an empty shell only through signed wire anchors and candidate revisions", async () => {
    const body = {
      requestId: "trip-create",
      name: "Future loop",
      driverId: null,
      truckId: null,
      trailerId: null,
      plannedStartAt: null,
      plannedEndAt: null,
      startAnchorReceipt: "signed-start",
      endAnchorReceipt: null,
      candidateSelections: [{ id: "candidate-1", expectedVersion: 2 }],
    };
    const response = await POST(new NextRequest("https://app.example.test/api/trips", {
      method: "POST",
      body: JSON.stringify(body),
    }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireTripWritesEnabledTx).toHaveBeenCalledWith({}, "org-a");
    expect(mocks.createTripFromWire).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ orgId: "org-a" }),
      body
    );

    const raw = await POST(new NextRequest("https://app.example.test/api/trips", {
      method: "POST",
      body: JSON.stringify({
        requestId: "raw-anchor",
        startAnchor: { name: "Client point", latitude: 42, longitude: -83 },
      }),
    }));
    expect(raw.status).toBe(400);
    expect(raw.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects unknown query keys and invalid statuses", async () => {
    const extra = await GET(new NextRequest("https://app.example.test/api/trips?surprise=true"));
    const badStatus = await GET(new NextRequest("https://app.example.test/api/trips?status=AlmostReady"));
    expect(extra.status).toBe(400);
    expect(badStatus.status).toBe(400);
    expect(mocks.readTripList).not.toHaveBeenCalled();
  });

  it("preserves the session gate response", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await GET(new NextRequest("https://app.example.test/api/trips"));
    expect(response.status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
