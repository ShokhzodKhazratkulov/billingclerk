import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  read: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/assignment-recommendation-server", () => ({
  readTripAssignmentRecommendationsTx: mocks.read,
  TripAssignmentRecommendationError: class TripAssignmentRecommendationError extends Error {},
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1" });
  mocks.withOrg.mockImplementation(async (_orgId: string, run: (tx: object) => unknown) => run({}));
  mocks.read.mockResolvedValue({ tripId: "trip-1", tripVersion: 4, recommendations: [] });
});

describe("GET /api/trips/:id/assignment-recommendations", () => {
  it("scopes a versioned repeatable-read recommendation to planning roles", async () => {
    const response = await GET(
      new NextRequest("https://app.example.test/api/trips/trip-1/assignment-recommendations?version=4"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.withOrg).toHaveBeenCalledWith(
      "org-a",
      expect.any(Function),
      { isolationLevel: "RepeatableRead" }
    );
    expect(mocks.read).toHaveBeenCalledWith({}, "org-a", "trip-1", 4);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("refuses missing versions before tenant work", async () => {
    const response = await GET(
      new NextRequest("https://app.example.test/api/trips/trip-1/assignment-recommendations"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("preserves the role gate", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await GET(
      new NextRequest("https://app.example.test/api/trips/trip-1/assignment-recommendations?version=4"),
      { params: Promise.resolve({ id: "trip-1" }) }
    );
    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
