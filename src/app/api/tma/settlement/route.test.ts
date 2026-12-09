import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

/**
 * GET /api/tma/settlement route-logic tests — DRIVER-ONLY access (an owner with no
 * driverId gets a 200 {statement:null, reason:"no_driver_profile"} so the client
 * shows an owner-preview empty state instead of a false error), latest-Finalized
 * ordered by WORK PERIOD through the shared latest-driver read helper.
 */
const requireTma = vi.fn();
const readLatestDriverStatement = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-tma", () => ({ requireTma: (...a: unknown[]) => requireTma(...a) }));
vi.mock("@/lib/latest-driver-statement", () => ({
  readLatestDriverStatement: (...a: unknown[]) =>
    readLatestDriverStatement(...a),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

import { GET } from "./route";

function req(): { headers: { get: () => null } } {
  return { headers: { get: () => null } };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/tma/settlement", () => {
  it("short-circuits on an auth failure", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    const res = await GET(req() as never);
    expect(res.status).toBe(401);
  });

  it("returns 200 {statement:null, reason:'no_driver_profile'} for an OWNER (no driverId)", async () => {
    // F4: not a 404 — tmaJson throws on non-2xx, which would surface a false error
    // banner during owner self-test. The client renders the owner-preview empty state.
    requireTma.mockResolvedValue({ orgId: "org_1", role: "owner", driverId: null, telegramId: "1" });
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ statement: null, reason: "no_driver_profile" });
    expect(readLatestDriverStatement).not.toHaveBeenCalled();
  });

  it("returns {statement:null} when the driver has no Finalized settlement", async () => {
    requireTma.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "drv_1", telegramId: "2" });
    readLatestDriverStatement.mockResolvedValue({ status: "not_found" });
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ statement: null });
  });

  it("reads the latest Finalized settlement and returns its VM", async () => {
    requireTma.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "drv_1", telegramId: "3" });
    readLatestDriverStatement.mockResolvedValue({
      status: "ok",
      settlementId: "set_9",
      settlementStatus: "Finalized",
      statement: { statementNumber: 7 },
    });
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ statement: { statementNumber: 7 } });
    expect(readLatestDriverStatement).toHaveBeenCalledWith("org_1", "drv_1");
  });

  it("returns {statement:null} when the shared read can't find the settlement", async () => {
    requireTma.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "drv_1", telegramId: "4" });
    readLatestDriverStatement.mockResolvedValue({ status: "not_found" });
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ statement: null });
  });
});
