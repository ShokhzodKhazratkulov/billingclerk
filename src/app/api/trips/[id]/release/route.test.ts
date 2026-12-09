import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  releaseTrip: vi.fn(),
  schedule: vi.fn(),
  requireTripWritesEnabledTx: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/release", () => ({ releaseTrip: mocks.releaseTrip }));
vi.mock("@/lib/mobile/operations-notifications", () => ({
  scheduleTripPlanNotification: mocks.schedule,
}));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: mocks.requireTripWritesEnabledTx,
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
}));

import { POST } from "./route";

const actor = { userId: "user-1", email: "owner@example.com", orgId: "org-1", role: "owner" };
const receipt = {
  tripId: "trip-1",
  tripNumber: "TRIP-000001",
  status: "Released",
  version: 3,
  effect: "released",
} as const;
const notification = {
  orgId: "org-1",
  driverId: "driver-1",
  tripId: "trip-1",
  tripNumber: "TRIP-000001",
  version: 3,
  kind: "released",
  loadCount: 2,
} as const;

function request() {
  return new NextRequest("https://example.com/api/trips/trip-1/release", {
    method: "POST",
    body: JSON.stringify({ requestId: "release-request-1", expectedVersion: 2 }),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.withOrg.mockImplementation((_orgId, callback) => callback({}));
});

describe("POST /api/trips/[id]/release", () => {
  it("schedules the single fresh release notification", async () => {
    mocks.releaseTrip.mockResolvedValue({ write: { ok: true, receipt }, notification });
    const response = await POST(request(), { params: Promise.resolve({ id: "trip-1" }) });
    expect(response.status).toBe(200);
    expect(mocks.schedule).toHaveBeenCalledOnce();
    expect(mocks.schedule).toHaveBeenCalledWith(notification);
  });

  it("does not schedule another notification for an idempotent replay", async () => {
    mocks.releaseTrip.mockResolvedValue({ write: { ok: true, receipt }, notification: null });
    const response = await POST(request(), { params: Promise.resolve({ id: "trip-1" }) });
    expect(response.status).toBe(200);
    expect(mocks.schedule).not.toHaveBeenCalled();
  });
});
