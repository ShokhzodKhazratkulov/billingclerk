/**
 * GET /api/reports/pnl (P-C.2 + adversarial-review FIX A/B) — route tests.
 * Seams: requireRole (role guard), isQboConfigured (dormant), getRevenueSummary +
 * getExpenseSummary + getExpenseCacheCoverage + countExpenseMonthsCovered (the
 * composed reads). Asserts:
 *  - FIX A: the requested window is MONTH-SNAPPED before BOTH summaries (call-args
 *    asserted), sub-month and month-crossing cases, effectiveFrom/effectiveTo in
 *    the response, and the default no-params window unchanged (current month).
 *  - FIX B: expenseCoverage full/partial/none grading from covered-vs-total months.
 *  - trueNet integer arithmetic, driver-pay no-double-count, dormant shape, role
 *    guard, from>to → 400.
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const session = { orgId: "org_test", role: "accountant", email: "a@t.com", userId: "u1" };
const requireRole = vi.fn(async () => session as unknown);
vi.mock("@/lib/require-role", () => ({ requireRole: (...a: unknown[]) => requireRole(...(a as [])) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const isQboConfigured = vi.fn(() => true);
vi.mock("@/lib/qbo/client", () => ({ isQboConfigured: () => isQboConfigured() }));

const getRevenueSummary = vi.fn();
vi.mock("@/lib/revenue-summary", () => ({ getRevenueSummary: (...a: unknown[]) => getRevenueSummary(...a) }));

const getExpenseSummary = vi.fn();
const getExpenseCacheCoverage = vi.fn();
const countExpenseMonthsCovered = vi.fn();
vi.mock("@/lib/qbo/pnl-sync", () => ({
  getExpenseSummary: (...a: unknown[]) => getExpenseSummary(...a),
  getExpenseCacheCoverage: (...a: unknown[]) => getExpenseCacheCoverage(...a),
  countExpenseMonthsCovered: (...a: unknown[]) => countExpenseMonthsCovered(...a),
}));

import { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { GET } from "./route";
import { firstDayOfMonthUTC, lastDayOfMonthUTC, toDayStringUTC } from "@/lib/date-utils";

function get(qs = "") {
  return new NextRequest(`http://x/api/reports/pnl${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session as unknown);
  isQboConfigured.mockReturnValue(true);
  getRevenueSummary.mockResolvedValue({
    grossCents: 1000000,
    driverPayCents: 700000,
    netCents: 300000,
    loadCount: 10,
    directLoadCount: 8,
    tripCount: 1,
    confirmedTripCount: 1,
    incompleteTripCount: 0,
    contributionComplete: true,
  });
  getExpenseSummary.mockResolvedValue({ byAccount: [], byClass: [], totalCents: 120000, driverPayExcludedCents: 5000, freshestFetchAt: null });
  getExpenseCacheCoverage.mockResolvedValue({ oldestPeriodStart: new Date("2025-12-01Z"), newestPeriodEnd: new Date("2026-01-31Z") });
  countExpenseMonthsCovered.mockResolvedValue(1); // default single-month window fully covered
});

describe("FIX A — month snapping (revenue and expenses read the IDENTICAL whole-month window)", () => {
  it("a sub-month range snaps to that whole month for BOTH summaries", async () => {
    const res = await GET(get("?from=2026-01-05&to=2026-01-10"));
    expect(res.status).toBe(200);

    // Revenue side got the SNAPPED window, not the raw picker days.
    const [, revFrom, revTo] = getRevenueSummary.mock.calls[0] as [string, Date, Date];
    expect(revFrom.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(revTo.toISOString()).toBe("2026-01-31T23:59:59.999Z");

    // Expense side got the EXACT SAME window (the whole point of the fix).
    const [, expFrom, expTo] = getExpenseSummary.mock.calls[0] as [string, Date, Date];
    expect(expFrom.getTime()).toBe(revFrom.getTime());
    expect(expTo.getTime()).toBe(revTo.getTime());

    // And the response reports what was actually used.
    const j = await res.json();
    expect(j.effectiveFrom).toBe("2026-01-01");
    expect(j.effectiveTo).toBe("2026-01-31");
    expect(j.expenseTotalMonths).toBe(1);
  });

  it("a month-crossing range widens to BOTH whole months", async () => {
    countExpenseMonthsCovered.mockResolvedValue(2);
    const res = await GET(get("?from=2026-01-20&to=2026-02-05"));
    const j = await res.json();
    expect(j.effectiveFrom).toBe("2026-01-01");
    expect(j.effectiveTo).toBe("2026-02-28"); // 2026 is not a leap year
    expect(j.expenseTotalMonths).toBe(2);
    const [, revFrom, revTo] = getRevenueSummary.mock.calls[0] as [string, Date, Date];
    expect(revFrom.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(revTo.toISOString()).toBe("2026-02-28T23:59:59.999Z");
  });

  it("default (no params) = the current whole month — pre-fix behavior unchanged (regression pin)", async () => {
    const res = await GET(get());
    const j = await res.json();
    const now = new Date();
    expect(j.effectiveFrom).toBe(toDayStringUTC(firstDayOfMonthUTC(now)));
    expect(j.effectiveTo).toBe(toDayStringUTC(lastDayOfMonthUTC(now)));
    expect(j.expenseTotalMonths).toBe(1);
  });
});

describe("FIX B — expenseCoverage grading over the effective window", () => {
  it("every month synced → 'full'", async () => {
    countExpenseMonthsCovered.mockResolvedValue(1); // 1 of 1
    const j = await (await GET(get("?from=2026-01-05&to=2026-01-10"))).json();
    expect(j.expenseCoverage).toBe("full");
    expect(j.expenseCoveredMonths).toBe(1);
    expect(j.expenseTotalMonths).toBe(1);
  });

  it("some months missing → 'partial' with the counts for the warning copy", async () => {
    countExpenseMonthsCovered.mockResolvedValue(2); // 2 of 3
    const j = await (await GET(get("?from=2026-01-15&to=2026-03-10"))).json();
    expect(j.expenseTotalMonths).toBe(3); // Jan, Feb, Mar
    expect(j.expenseCoveredMonths).toBe(2);
    expect(j.expenseCoverage).toBe("partial");
  });

  it("no month synced → 'none' (the card must NOT present a true net)", async () => {
    countExpenseMonthsCovered.mockResolvedValue(0);
    const j = await (await GET(get("?from=2025-06-01&to=2025-06-30"))).json();
    expect(j.expenseCoverage).toBe("none");
    expect(j.expenseCoveredMonths).toBe(0);
  });

  it("counts are computed over the SNAPPED window (call-args asserted)", async () => {
    await GET(get("?from=2026-01-20&to=2026-02-05"));
    const [, covFrom, covTo] = countExpenseMonthsCovered.mock.calls[0] as [string, Date, Date];
    expect(covFrom.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(covTo.toISOString()).toBe("2026-02-28T23:59:59.999Z");
  });
});

describe("trueNet arithmetic", () => {
  it("trueNet = revenue − driverPay − qboExpense (integer cents)", async () => {
    const res = await GET(get());
    expect(res.status).toBe(200);
    const j = await res.json();
    // 1,000,000 − 700,000 − 120,000 = 180,000
    expect(j.trueNetCents).toBe(180000);
    expect(j.revenueCents).toBe(1000000);
    expect(j.driverPayCents).toBe(700000);
    expect(j.qboExpenseCents).toBe(120000);
    expect(j.tmsNetCents).toBe(300000);
    expect(j.configured).toBe(true);
    expect(j.tripPayCoverage).toEqual({
      complete: true,
      tripCount: 1,
      confirmedTripCount: 1,
      incompleteTripCount: 0,
    });
  });

  it("surfaces driverPayExcludedCents (no double-count transparency)", async () => {
    const j = await (await GET(get())).json();
    expect(j.driverPayExcludedCents).toBe(5000);
  });

  it("returns cacheCoverage as ISO strings", async () => {
    const j = await (await GET(get())).json();
    expect(j.cacheCoverage.oldestPeriodStart).toBe("2025-12-01T00:00:00.000Z");
    expect(j.cacheCoverage.newestPeriodEnd).toBe("2026-01-31T00:00:00.000Z");
  });
});

describe("dormant QBO", () => {
  it("configured:false, zeroed expenses, coverage 'none', trueNet = revenue − driverPay only", async () => {
    isQboConfigured.mockReturnValue(false);
    const res = await GET(get());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.configured).toBe(false);
    expect(j.qboExpenseCents).toBe(0);
    expect(j.trueNetCents).toBe(300000); // 1,000,000 − 700,000
    expect(j.expenseCoverage).toBe("none");
    expect(j.expenseCoveredMonths).toBe(0);
    expect(j.expenseTotalMonths).toBe(1); // current-month default window
    expect(j.effectiveFrom).toBe(toDayStringUTC(firstDayOfMonthUTC(new Date())));
    expect(j.cacheCoverage.oldestPeriodStart).toBeNull();
    expect(getExpenseSummary).not.toHaveBeenCalled();
    expect(countExpenseMonthsCovered).not.toHaveBeenCalled();
  });
});

describe("Trip pay coverage", () => {
  it("keeps revenue exact but refuses TMS and true net when completed Trip pay is unknown", async () => {
    getRevenueSummary.mockResolvedValue({
      grossCents: 1000000,
      driverPayCents: 400000,
      netCents: 200000,
      loadCount: 10,
      directLoadCount: 7,
      tripCount: 2,
      confirmedTripCount: 1,
      incompleteTripCount: 1,
      contributionComplete: false,
    });

    const body = await (await GET(get())).json();
    expect(body.revenueCents).toBe(1000000);
    expect(body.tmsNetCents).toBeNull();
    expect(body.trueNetCents).toBeNull();
    expect(body.tripPayCoverage).toEqual({
      complete: false,
      tripCount: 2,
      confirmedTripCount: 1,
      incompleteTripCount: 1,
    });
  });
});

describe("role guard + validation", () => {
  it("forwards the requireRole NextResponse (403) unchanged", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as unknown);
    const res = await GET(get());
    expect(res.status).toBe(403);
    expect(getRevenueSummary).not.toHaveBeenCalled();
  });

  it("from > to → 400 (schema refine), no reads", async () => {
    const res = await GET(get("?from=2026-02-01&to=2026-01-01"));
    expect(res.status).toBe(400);
    expect(getRevenueSummary).not.toHaveBeenCalled();
  });
});
