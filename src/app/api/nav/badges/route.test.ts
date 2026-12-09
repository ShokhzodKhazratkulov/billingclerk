import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const { session, requireOrgSession, getNavBadgeCounts, captureError } = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "readonly",
    email: "viewer@example.com",
    userId: "user_1",
  };
  return {
    session,
    requireOrgSession: vi.fn(async () => session),
    getNavBadgeCounts: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/nav/badges-service", () => ({ getNavBadgeCounts }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue(session);
  getNavBadgeCounts.mockResolvedValue({ unassigned: 3, overdue: 1 });
});

describe("GET /api/nav/badges", () => {
  it("returns badge counts for authenticated session with cache-control headers", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ unassigned: 3, overdue: 1 });
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache, must-revalidate");
    expect(getNavBadgeCounts).toHaveBeenCalledWith("org_1");
  });

  it("returns 401/403 when session check fails", async () => {
    requireOrgSession.mockResolvedValueOnce(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as never
    );

    const res = await GET();
    expect(res.status).toBe(401);
    expect(getNavBadgeCounts).not.toHaveBeenCalled();
  });

  it("returns 500 and captures error on failure", async () => {
    getNavBadgeCounts.mockRejectedValueOnce(new Error("Database failure"));

    const res = await GET();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: "Failed to fetch badge counts" });
    expect(captureError).toHaveBeenCalled();
  });
});
