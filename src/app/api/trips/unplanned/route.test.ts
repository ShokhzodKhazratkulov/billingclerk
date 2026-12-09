import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readUnplannedFreight: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/read", () => ({ readUnplannedFreight: mocks.readUnplannedFreight }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", role: "dispatcher" });
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({}));
  mocks.readUnplannedFreight.mockResolvedValue({ items: [], eligibleCount: 0 });
});

describe("GET /api/trips/unplanned", () => {
  it("returns the server-classified eligibility envelope", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ items: [], eligibleCount: 0 });
    expect(mocks.readUnplannedFreight).toHaveBeenCalledWith({}, "org-a");
  });

  it("preserves authentication failures", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    expect((await GET()).status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
