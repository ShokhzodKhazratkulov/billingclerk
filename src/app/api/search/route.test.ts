import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  checkRateLimit: vi.fn(),
  withOrg: vi.fn(),
  searchOrg: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: (result: { retryAfterSeconds: number }) =>
    NextResponse.json({ error: "limited" }, {
      status: 429,
      headers: { "Retry-After": String(result.retryAfterSeconds) },
    }),
}));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/search")>();
  return { ...actual, searchOrg: mocks.searchOrg };
});

import { GET } from "./route";

const result = {
  loads: [
    {
      id: "load-1",
      loadNumber: "BC-1",
      customerName: "Acme",
      origin: "Dallas",
      destination: "Austin",
      status: "Pending",
    },
  ],
  customers: [],
  drivers: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue({ orgId: "org-a" });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.searchOrg.mockResolvedValue(result);
  mocks.withOrg.mockImplementation(async (_orgId, callback) => callback("tx"));
});

describe("GET /api/search extraction wiring", () => {
  it("keeps auth/rate limiting outside and calls the shared reader in withOrg", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/search?q=%20%20needle%20%20")
    );

    expect(mocks.checkRateLimit).toHaveBeenCalledWith("search", "org-a");
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.searchOrg).toHaveBeenCalledWith("tx", "org-a", "needle");
    expect(await response.json()).toEqual(result);
  });

  it("preserves the empty-group fast path without opening a transaction", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/search?q=%20%20%20")
    );

    expect(await response.json()).toEqual({ loads: [], customers: [], drivers: [] });
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.searchOrg).not.toHaveBeenCalled();
  });

  it("returns an auth response before consuming rate-limit capacity", async () => {
    const unauthorized = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mocks.requireOrgSession.mockResolvedValue(unauthorized);

    const response = await GET(new NextRequest("http://localhost/api/search?q=needle"));

    expect(response).toBe(unauthorized);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
