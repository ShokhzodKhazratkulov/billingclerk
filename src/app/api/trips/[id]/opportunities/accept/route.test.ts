import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  writesEnabled: vi.fn(),
  accept: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/settings", () => ({ requireTripWritesEnabledTx: mocks.writesEnabled }));
vi.mock("@/lib/trips/opportunity-accept-server", () => ({ acceptTripOpportunity: mocks.accept }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { POST } from "./route";

const body = {
  requestId: "request-1",
  expectedVersion: 7,
  sourceFingerprint: "a".repeat(64),
  loadId: "load-1",
};

function request(value: unknown = body): NextRequest {
  return new NextRequest(
    "https://app.example.test/api/trips/trip-1/opportunities/accept",
    { method: "POST", body: JSON.stringify(value) }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({
    orgId: "org-a",
    userId: "user-1",
    email: "dispatcher@example.test",
    role: "dispatcher",
  });
  mocks.withOrg.mockImplementation(async (
    _orgId: string,
    callback: (tx: object) => unknown
  ) => callback({}));
  mocks.accept.mockResolvedValue({
    ok: true,
    receipt: {
      tripId: "trip-1",
      tripNumber: "T-1",
      status: "Planning",
      version: 8,
      effect: "load_added",
    },
  });
});

describe("POST /api/trips/[id]/opportunities/accept", () => {
  it("is admin/dispatcher-only and executes one tenant transaction", async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.writesEnabled).toHaveBeenCalledWith(expect.anything(), "org-a");
    expect(mocks.accept).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ orgId: "org-a", userId: "user-1" }),
      "trip-1",
      body
    );
  });

  it("rejects extra or malformed fields before transaction work", async () => {
    const response = await POST(request({ ...body, insertionIndex: 0 }), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("preserves stale and cross-org write failures", async () => {
    mocks.accept.mockResolvedValueOnce({
      ok: false,
      code: "opportunity_stale",
      message: "Refresh suggestions",
      currentVersion: 8,
    });
    const stale = await POST(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({
      code: "opportunity_stale",
      currentVersion: 8,
    });

    mocks.accept.mockResolvedValueOnce({
      ok: false,
      code: "load_not_found",
      message: "Load not found.",
    });
    const absent = await POST(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });
    expect(absent.status).toBe(404);
  });

  it("preserves authentication failures without touching the tenant", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await POST(request(), {
      params: Promise.resolve({ id: "trip-1" }),
    });

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
