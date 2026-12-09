import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  requireTripWritesEnabledTx: vi.fn(),
  requireTripDriverPayEnabled: vi.fn(),
  takeTripFeatureLock: vi.fn(),
  previewTripCompensationTx: vi.fn(),
  confirmTripCompensationTx: vi.fn(),
  voidTripCompensationTx: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: mocks.requireTripWritesEnabledTx,
  requireTripDriverPayEnabled: mocks.requireTripDriverPayEnabled,
  takeTripFeatureLock: mocks.takeTripFeatureLock,
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
  TripDriverPayDisabledError: class TripDriverPayDisabledError extends Error {},
}));
vi.mock("@/lib/trips/compensation-server", () => ({
  previewTripCompensationTx: mocks.previewTripCompensationTx,
  confirmTripCompensationTx: mocks.confirmTripCompensationTx,
  voidTripCompensationTx: mocks.voidTripCompensationTx,
  TripCompensationReadError: class TripCompensationReadError extends Error {},
}));
vi.mock("@/lib/trips/compensation-policy-server", () => ({
  TripCompensationPolicyError: class TripCompensationPolicyError extends Error {},
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { DELETE, GET, POST } from "./route";

const actor = {
  userId: "user-1",
  email: "owner@example.com",
  orgId: "org-1",
  role: "owner",
};
const context = { params: Promise.resolve({ id: "trip-1" }) };
const settings = { tripsEnabled: true, driverPayEnabled: true };
const preview = {
  tripId: "trip-1",
  tripNumber: "TRIP-1",
  driverId: "driver-1",
  completedAt: "2026-08-21T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.withOrg.mockImplementation((_orgId, callback) => callback({ tx: true }));
  mocks.requireTripWritesEnabledTx.mockResolvedValue(settings);
  mocks.previewTripCompensationTx.mockResolvedValue(preview);
  mocks.confirmTripCompensationTx.mockResolvedValue({
    ok: true,
    receipt: {
      tripId: "trip-1",
      tripNumber: "TRIP-1",
      status: "Completed",
      version: 7,
      effect: "compensation_confirmed",
      subjectId: "comp-1",
    },
  });
  mocks.voidTripCompensationTx.mockResolvedValue({
    ok: true,
    receipt: {
      tripId: "trip-1",
      tripNumber: "TRIP-1",
      status: "Completed",
      version: 7,
      effect: "compensation_voided",
      subjectId: "comp-1",
    },
  });
});

describe("Trip compensation route", () => {
  it("gates a read through both Trip and driver-pay settings", async () => {
    const response = await GET(
      new NextRequest("https://example.test/api/trips/trip-1/compensation"),
      context
    );
    expect(response.status).toBe(200);
    expect(mocks.requireTripWritesEnabledTx).toHaveBeenCalledWith({ tx: true }, "org-1");
    expect(mocks.requireTripDriverPayEnabled).toHaveBeenCalledWith(settings);
    expect(mocks.previewTripCompensationTx).toHaveBeenCalledWith(
      { tx: true },
      "org-1",
      "trip-1"
    );
  });

  it("validates and delegates an idempotent confirmation", async () => {
    const response = await POST(new NextRequest(
      "https://example.test/api/trips/trip-1/compensation",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: "confirm-1" }),
      }
    ), context);
    expect(response.status).toBe(201);
    expect(mocks.confirmTripCompensationTx).toHaveBeenCalledWith(
      { tx: true }, actor, "trip-1", { requestId: "confirm-1" }
    );
  });

  it("takes only the serialization lock for a recovery void", async () => {
    const response = await DELETE(new NextRequest(
      "https://example.test/api/trips/trip-1/compensation",
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: "void-1", reason: "Incorrect pay policy" }),
      }
    ), context);
    expect(response.status).toBe(200);
    expect(mocks.takeTripFeatureLock).toHaveBeenCalledWith({ tx: true }, "org-1");
    expect(mocks.requireTripDriverPayEnabled).not.toHaveBeenCalled();
    expect(mocks.voidTripCompensationTx).toHaveBeenCalledWith(
      { tx: true }, actor, "trip-1", {
        requestId: "void-1",
        reason: "Incorrect pay policy",
      }
    );
  });

  it("rejects malformed money before opening a tenant transaction", async () => {
    const response = await POST(new NextRequest(
      "https://example.test/api/trips/trip-1/compensation",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: "confirm-1", manualDriverPayCents: 1.5 }),
      }
    ), context);
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("preserves the authorization response", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await GET(
      new NextRequest("https://example.test/api/trips/trip-1/compensation"),
      context
    );
    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
