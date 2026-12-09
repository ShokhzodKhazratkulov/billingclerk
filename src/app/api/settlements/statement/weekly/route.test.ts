import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireOrgSession = vi.fn();
const readWeeklyStatementDeliveries = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: () => requireOrgSession() }));
vi.mock("@/lib/statement-weekly", () => ({
  readWeeklyStatementDeliveries: (...args: unknown[]) => readWeeklyStatementDeliveries(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import { GET } from "./route";

function request(query = "from=2026-07-13&to=2026-07-19") {
  return new NextRequest(`http://x/api/settlements/statement/weekly?${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue({ orgId: "org-1", role: "dispatcher" });
  readWeeklyStatementDeliveries.mockResolvedValue([{ id: "stmt-1", driverId: "driver-1" }]);
});

describe("GET /api/settlements/statement/weekly", () => {
  it("returns the fleet-wide week index to an authenticated org member", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(requireOrgSession).toHaveBeenCalledTimes(1);
    expect(readWeeklyStatementDeliveries).toHaveBeenCalledWith("org-1", "2026-07-13", "2026-07-19");
    await expect(response.json()).resolves.toEqual({ statements: [{ id: "stmt-1", driverId: "driver-1" }] });
  });

  it("rejects invalid or reversed periods before the database read", async () => {
    const response = await GET(request("from=2026-07-20&to=2026-07-19"));
    expect(response.status).toBe(400);
    expect(readWeeklyStatementDeliveries).not.toHaveBeenCalled();
  });

  it("fails closed when the role gate rejects the caller", async () => {
    requireOrgSession.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(readWeeklyStatementDeliveries).not.toHaveBeenCalled();
  });

  it("captures unexpected read failures", async () => {
    readWeeklyStatementDeliveries.mockRejectedValue(new Error("database unavailable"));
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({
      scope: "api.settlements.statement.weekly.GET",
    }));
  });
});
