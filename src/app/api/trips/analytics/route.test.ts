import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readTripAnalyticsTx: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/analytics-read", () => ({
  readTripAnalyticsTx: mocks.readTripAnalyticsTx,
  TripAnalyticsScopeError: class TripAnalyticsScopeError extends Error {},
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET } from "./route";

const summary = {
  scope: { tripCount: 1 },
  money: { tripGrossCents: 250_625 },
  service: {},
  workflow: { awaitingCloseCount: 0, awaitingSettlementCount: 1 },
  equipment: { trucks: [], trailers: [] },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1", role: "dispatcher" });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({}));
  mocks.readTripAnalyticsTx.mockResolvedValue(summary);
});

describe("GET /api/trips/analytics", () => {
  it("authenticates and runs the exact validated board scope under RLS", async () => {
    const request = new NextRequest(
      "https://app.example.test/api/trips/analytics?status=Completed&driverId=driver-1&plannedFrom=2026-02-13T00%3A00%3A00.000Z"
    );
    const response = await GET(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(summary);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    expect(mocks.readTripAnalyticsTx).toHaveBeenCalledWith({}, "org-a", {
      status: "Completed",
      driverId: "driver-1",
      plannedFrom: "2026-02-13T00:00:00.000Z",
    });
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
  });

  it("rejects unknown filters before reading the database", async () => {
    const response = await GET(
      new NextRequest("https://app.example.test/api/trips/analytics?surprise=true")
    );
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("preserves the session gate", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await GET(new NextRequest("https://app.example.test/api/trips/analytics"));
    expect(response.status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
