import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireMobileContext = vi.fn();
const mobileCapabilitiesForRole = vi.fn();
const readLatestDriverStatement = vi.fn();
const toMobileSettlementStatement = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) =>
    requireMobileContext(...args),
}));
vi.mock("@/lib/mobile/capabilities", () => ({
  mobileCapabilitiesForRole: (...args: unknown[]) =>
    mobileCapabilitiesForRole(...args),
}));
vi.mock("@/lib/latest-driver-statement", () => ({
  readLatestDriverStatement: (...args: unknown[]) =>
    readLatestDriverStatement(...args),
}));
vi.mock("@/lib/mobile/settlement-contract", () => ({
  toMobileSettlementStatement: (...args: unknown[]) =>
    toMobileSettlementStatement(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

import { GET } from "./route";

const driverContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(driverContext);
  mobileCapabilitiesForRole.mockReturnValue(["settlements.view.own"]);
});

describe("GET /api/mobile/v1/settlements/latest", () => {
  it("short-circuits on mobile authentication failure", async () => {
    requireMobileContext.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await GET();

    expect(response.status).toBe(401);
    expect(readLatestDriverStatement).not.toHaveBeenCalled();
  });

  it("denies non-driver roles at the server boundary", async () => {
    requireMobileContext.mockResolvedValue({
      ...driverContext,
      role: "accountant",
      driverId: null,
    });
    mobileCapabilitiesForRole.mockReturnValue(["money.view"]);

    const response = await GET();

    expect(response.status).toBe(403);
    expect(readLatestDriverStatement).not.toHaveBeenCalled();
  });

  it("denies a driver context without the own-statement capability", async () => {
    mobileCapabilitiesForRole.mockReturnValue([]);

    const response = await GET();

    expect(response.status).toBe(403);
    expect(readLatestDriverStatement).not.toHaveBeenCalled();
  });

  it("returns a successful empty state when no statement of record exists", async () => {
    readLatestDriverStatement.mockResolvedValue({ status: "not_found" });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ statement: null });
    expect(readLatestDriverStatement).toHaveBeenCalledWith(
      "org-1",
      "driver-1"
    );
  });

  it("returns the client-safe projection for the authenticated driver", async () => {
    const statement = { meta: { statementNumber: 7 } };
    readLatestDriverStatement.mockResolvedValue({
      status: "ok",
      settlementId: "settlement-7",
      settlementStatus: "Paid",
      statement,
    });
    toMobileSettlementStatement.mockReturnValue({
      id: "settlement-7",
      status: "Paid",
    });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      statement: { id: "settlement-7", status: "Paid" },
    });
    expect(toMobileSettlementStatement).toHaveBeenCalledWith({
      id: "settlement-7",
      status: "Paid",
      statement,
    });
  });

  it("captures unexpected failures without exposing error detail", async () => {
    const failure = new Error("database detail");
    readLatestDriverStatement.mockRejectedValue(failure);

    const response = await GET();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to load your latest settlement",
    });
    expect(captureError).toHaveBeenCalledWith(failure, {
      scope: "api.mobile.settlements.latest.GET",
      extra: { orgId: "org-1" },
    });
  });
});
