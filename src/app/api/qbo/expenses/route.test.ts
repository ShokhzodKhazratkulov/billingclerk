/**
 * GET /api/qbo/expenses (P-C.2 upgrade + adversarial-review FIX A) — route tests.
 * Asserts the from<=to validation (400), the cacheCoverage passthrough (empty
 * cache → nulls; populated → min/max ISO), the MONTH SNAPPING of the requested
 * window (call-args asserted) with effectiveFrom/effectiveTo reported, the
 * default no-params window unchanged (regression pin), and the dormant shape.
 *
 * Seams: requireRole, isQboConfigured, getExpenseSummary + getExpenseCacheCoverage.
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const session = { orgId: "org_test", role: "accountant", email: "a@t.com", userId: "u1" };
const requireRole = vi.fn(async () => session as unknown);
vi.mock("@/lib/require-role", () => ({ requireRole: (...a: unknown[]) => requireRole(...(a as [])) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const isQboConfigured = vi.fn(() => true);
vi.mock("@/lib/qbo/client", () => ({ isQboConfigured: () => isQboConfigured() }));

const getExpenseSummary = vi.fn();
const getExpenseCacheCoverage = vi.fn();
vi.mock("@/lib/qbo/pnl-sync", () => ({
  getExpenseSummary: (...a: unknown[]) => getExpenseSummary(...a),
  getExpenseCacheCoverage: (...a: unknown[]) => getExpenseCacheCoverage(...a),
}));

import { NextRequest } from "next/server";
import { GET } from "./route";
import { firstDayOfMonthUTC, lastDayOfMonthUTC, toDayStringUTC } from "@/lib/date-utils";

function get(qs = "") {
  return new NextRequest(`http://x/api/qbo/expenses${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session as unknown);
  isQboConfigured.mockReturnValue(true);
  getExpenseSummary.mockResolvedValue({ byAccount: [{ accountName: "Fuel", amountCents: 50000 }], byClass: [], totalCents: 50000, driverPayExcludedCents: 0, freshestFetchAt: new Date("2026-01-15Z") });
  getExpenseCacheCoverage.mockResolvedValue({ oldestPeriodStart: new Date("2025-12-01Z"), newestPeriodEnd: new Date("2026-01-31Z") });
});

describe("from<=to validation", () => {
  it("from > to → 400, no reads", async () => {
    const res = await GET(get("?from=2026-02-01&to=2026-01-01"));
    expect(res.status).toBe(400);
    expect(getExpenseSummary).not.toHaveBeenCalled();
  });

  it("from == to → allowed (single-day range, snapped to its whole month)", async () => {
    const res = await GET(get("?from=2026-01-15&to=2026-01-15"));
    expect(res.status).toBe(200);
    expect(getExpenseSummary).toHaveBeenCalledTimes(1);
  });
});

describe("FIX A — month snapping + effective window reporting", () => {
  it("a mid-month range snaps to whole months for getExpenseSummary (call args)", async () => {
    const res = await GET(get("?from=2026-01-05&to=2026-01-10"));
    const [, from, to] = getExpenseSummary.mock.calls[0] as [string, Date, Date];
    expect(from.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-01-31T23:59:59.999Z");
    const j = await res.json();
    expect(j.effectiveFrom).toBe("2026-01-01");
    expect(j.effectiveTo).toBe("2026-01-31");
  });

  it("a month-crossing range widens to both whole months", async () => {
    const j = await (await GET(get("?from=2026-01-20&to=2026-02-05"))).json();
    expect(j.effectiveFrom).toBe("2026-01-01");
    expect(j.effectiveTo).toBe("2026-02-28"); // 2026 is not a leap year
  });

  it("default (no params) = current whole month — behavior unchanged (regression pin)", async () => {
    const j = await (await GET(get())).json();
    const now = new Date();
    expect(j.effectiveFrom).toBe(toDayStringUTC(firstDayOfMonthUTC(now)));
    expect(j.effectiveTo).toBe(toDayStringUTC(lastDayOfMonthUTC(now)));
    const [, from, to] = getExpenseSummary.mock.calls[0] as [string, Date, Date];
    expect(from.getTime()).toBe(firstDayOfMonthUTC(now).getTime());
    expect(to.getTime()).toBe(lastDayOfMonthUTC(now).getTime());
  });
});

describe("cacheCoverage", () => {
  it("populated cache → min/max as ISO strings", async () => {
    const j = await (await GET(get())).json();
    expect(j.cacheCoverage.oldestPeriodStart).toBe("2025-12-01T00:00:00.000Z");
    expect(j.cacheCoverage.newestPeriodEnd).toBe("2026-01-31T00:00:00.000Z");
  });

  it("empty cache → nulls", async () => {
    getExpenseCacheCoverage.mockResolvedValue({ oldestPeriodStart: null, newestPeriodEnd: null });
    const j = await (await GET(get())).json();
    expect(j.cacheCoverage.oldestPeriodStart).toBeNull();
    expect(j.cacheCoverage.newestPeriodEnd).toBeNull();
  });
});

describe("dormant shape preserved", () => {
  it("not configured → configured:false, coverage + effective window nulls, no reads", async () => {
    isQboConfigured.mockReturnValue(false);
    const res = await GET(get());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.configured).toBe(false);
    expect(j.cacheCoverage.oldestPeriodStart).toBeNull();
    expect(j.effectiveFrom).toBeNull(); // dormant answers before the query parses
    expect(j.effectiveTo).toBeNull();
    expect(getExpenseSummary).not.toHaveBeenCalled();
    expect(getExpenseCacheCoverage).not.toHaveBeenCalled();
  });
});
