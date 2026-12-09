import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readTripDetail: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/read", () => ({ readTripDetail: mocks.readTripDetail }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1", role: "dispatcher" });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({}));
});

describe("GET /api/trips/[id]", () => {
  it("awaits route params and returns tenant-scoped detail", async () => {
    mocks.readTripDetail.mockResolvedValue({ id: "trip-1" });
    const response = await GET(new Request("https://app.example.test/api/trips/trip-1"), {
      params: Promise.resolve({ id: "trip-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.readTripDetail).toHaveBeenCalledWith({}, "org-a", "trip-1");
  });

  it("passes a shared Trip code through to the org-scoped read unchanged", async () => {
    mocks.readTripDetail.mockResolvedValue({ id: "trip-1", tripNumber: "TRIP-000002" });
    const response = await GET(new Request("https://app.example.test/api/trips/TRIP-000002"), {
      params: Promise.resolve({ id: "TRIP-000002" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.readTripDetail).toHaveBeenCalledWith({}, "org-a", "TRIP-000002");
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function), {
      isolationLevel: "RepeatableRead",
    });
  });

  it("returns 404 without leaking another tenant's Trip", async () => {
    mocks.readTripDetail.mockResolvedValue(null);
    const response = await GET(new Request("https://app.example.test/api/trips/missing"), {
      params: Promise.resolve({ id: "missing" }),
    });
    expect(response.status).toBe(404);
  });

  it("preserves authentication failures", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await GET(new Request("https://app.example.test/api/trips/trip-1"), {
      params: Promise.resolve({ id: "trip-1" }),
    });
    expect(response.status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
