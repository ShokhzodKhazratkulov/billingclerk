import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  requireTripWritesEnabledTx: vi.fn(),
  updateTripPlan: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: mocks.requireTripWritesEnabledTx,
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
  TripDriverPayDisabledError: class TripDriverPayDisabledError extends Error {},
}));
vi.mock("@/lib/trips/plan-update", () => ({ updateTripPlan: mocks.updateTripPlan }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { PUT } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({
    orgId: "org-a",
    userId: "user-a",
    role: "dispatcher",
  });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({}));
  mocks.updateTripPlan.mockResolvedValue({
    ok: true,
    receipt: {
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
      status: "Planning",
      version: 3,
      effect: "plan_updated",
    },
  });
});

describe("PUT /api/trips/[id]/plan", () => {
  it("validates a versioned permanent-anchor edit and returns private receipt", async () => {
    const body = {
      requestId: "plan-update",
      expectedVersion: 2,
      name: "Detroit loop",
      plannedStartAt: "2026-08-25T12:00:00.000Z",
      plannedEndAt: null,
      startAnchor: { action: "replace", receipt: "signed-start" },
      endAnchor: { action: "clear" },
    };
    const response = await PUT(new NextRequest(
      "https://app.example.test/api/trips/trip-1/plan",
      { method: "PUT", body: JSON.stringify(body) }
    ), { params: Promise.resolve({ id: "trip-1" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.requireTripWritesEnabledTx).toHaveBeenCalledWith({}, "org-a");
    expect(mocks.updateTripPlan).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ orgId: "org-a" }),
      "trip-1",
      body
    );
  });

  it("rejects raw anchor facts, reversed dates, and forbidden roles before writes", async () => {
    const invalid = await PUT(new NextRequest(
      "https://app.example.test/api/trips/trip-1/plan",
      {
        method: "PUT",
        body: JSON.stringify({
          requestId: "plan-update",
          expectedVersion: 2,
          plannedStartAt: "2026-08-25T12:00:00.000Z",
          plannedEndAt: "2026-08-25T11:00:00.000Z",
          startAnchor: { action: "replace", latitude: 42, longitude: -83 },
          endAnchor: { action: "keep" },
        }),
      }
    ), { params: Promise.resolve({ id: "trip-1" }) });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.updateTripPlan).not.toHaveBeenCalled();

    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const forbidden = await PUT(new NextRequest(
      "https://app.example.test/api/trips/trip-1/plan",
      { method: "PUT", body: "{}" }
    ), { params: Promise.resolve({ id: "trip-1" }) });
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
