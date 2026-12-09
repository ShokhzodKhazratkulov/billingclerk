/**
 * QBO pnl-sync — unit tests for the P2-5 ProfitAndLoss expense read-back.
 *
 * Two layers:
 *  - parsePnlExpenses is PURE — tested directly against realistic Intuit report
 *    fixtures (class-summarized and plain), edge/empty/garbage/negative cells, and
 *    the "Total"-column / "Total Expenses"-summary-row skips.
 *  - pullExpensesForPeriod / syncQboExpenses / getExpenseSummary talk to QBO via
 *    qboFetch + isQboConfigured (@/lib/qbo/client) and the DB via withOrg
 *    (@/lib/with-org); the seam mirrors bill-sync.test.ts — mock those three
 *    (plus @/lib/observe so a captured error never reaches Sentry), and drive
 *    withOrg's callback with a fake tx so the delete/create/read paths execute.
 *
 * FIXTURE PROVENANCE: the report shapes below mirror Intuit's documented
 * ProfitAndLoss report JSON contract — top-level { Header, Columns:{Column[]},
 * Rows:{Row[]} }; an Expenses Section row carries `group:"Expenses"` + a Header
 * (ColData[0].value "Expenses") + nested Rows + a Summary ("Total Expenses"); each
 * leaf Data row's ColData[0].value is the account name and ColData[i].value is the
 * amount (a dollar decimal string) for column i; with summarize_column_by=Classes
 * the Columns after the first are Class columns with a trailing "Total" column.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// --- QBO transport + config seam -------------------------------------------
const qboFetch = vi.fn();
const isQboConfigured = vi.fn();
vi.mock("@/lib/qbo/client", () => ({
  qboFetch: (...a: unknown[]) => qboFetch(...a),
  isQboConfigured: () => isQboConfigured(),
}));

// --- Observability seam (swallow so nothing reaches Sentry) ----------------
const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));

// --- DB seam: withOrg(orgId, fn) runs fn with a fake tx --------------------
const expenseDeleteMany = vi.fn();
const expenseCreateMany = vi.fn();
const expenseFindMany = vi.fn();
const expenseAggregate = vi.fn();
// F-A: pullExpensesForPeriod takes a pg advisory xact lock (raw SELECT) before
// the delete+insert replace, serializing concurrent same-period pulls.
const txExecuteRaw = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      $executeRaw: (...a: unknown[]) => txExecuteRaw(...a),
      qboExpenseLine: {
        deleteMany: (...a: unknown[]) => expenseDeleteMany(...a),
        createMany: (...a: unknown[]) => expenseCreateMany(...a),
        findMany: (...a: unknown[]) => expenseFindMany(...a),
        aggregate: (...a: unknown[]) => expenseAggregate(...a),
      },
    }),
}));

import {
  parsePnlExpenses,
  pullExpensesForPeriod,
  syncQboExpenses,
  getExpenseSummary,
  getExpenseCacheCoverage,
  countExpenseMonthsCovered,
} from "./pnl-sync";
import { MoneyError } from "@/lib/money";
// The Driver Pay account name is the single source of truth in bill-sync — the
// exclusion test imports it rather than re-typing the string.
import { DRIVER_PAY_ACCOUNT_NAME } from "./bill-sync";

beforeEach(() => {
  qboFetch.mockReset();
  isQboConfigured.mockReset();
  isQboConfigured.mockReturnValue(true); // default: QBO configured
  captureError.mockReset();
  expenseDeleteMany.mockReset();
  expenseDeleteMany.mockResolvedValue({ count: 0 });
  expenseCreateMany.mockReset();
  expenseCreateMany.mockResolvedValue({ count: 0 });
  expenseFindMany.mockReset();
  expenseFindMany.mockResolvedValue([]);
  expenseAggregate.mockReset();
  expenseAggregate.mockResolvedValue({ _min: { periodStart: null }, _max: { periodEnd: null } });
  txExecuteRaw.mockReset();
  txExecuteRaw.mockResolvedValue(1); // F-A advisory-lock $executeRaw resolves by default
});

// ---------------------------------------------------------------------------
// Fixtures — Intuit ProfitAndLoss report shapes.
// ---------------------------------------------------------------------------

/** A class-summarized report: 3 columns = [account label, "Truck 1", "Truck 2",
 *  "Total"]. Two leaf expense accounts + a Driver Pay account (the double-count
 *  trap). Includes an empty cell (Truck 2 for Insurance = $0/absent) and a negative
 *  cell (a fuel refund credit). The section carries a "Total Expenses" Summary. */
function classReport() {
  return {
    Header: { ReportName: "ProfitAndLoss" },
    Columns: {
      Column: [
        { ColTitle: "", ColType: "Account" },
        { ColTitle: "Truck 1", ColType: "Money" },
        { ColTitle: "Truck 2", ColType: "Money" },
        { ColTitle: "Total", ColType: "Money" },
      ],
    },
    Rows: {
      Row: [
        // (An Income section would precede — omitted; parser only reads Expenses.)
        {
          type: "Section",
          group: "Expenses",
          Header: { ColData: [{ value: "Expenses" }, { value: "" }, { value: "" }, { value: "" }] },
          Rows: {
            Row: [
              {
                type: "Data",
                ColData: [
                  { value: "Fuel", id: "82" },
                  { value: "1,000.00" },
                  { value: "-50.00" }, // negative: a fuel refund credit
                  { value: "950.00" },
                ],
              },
              {
                type: "Data",
                ColData: [
                  { value: "Insurance", id: "83" },
                  { value: "300.00" },
                  { value: "" }, // empty cell = $0/absent, NOT garbage
                  { value: "300.00" },
                ],
              },
              {
                type: "Data",
                ColData: [
                  { value: "Driver Pay", id: "90" }, // the double-count trap account
                  { value: "5,000.00" },
                  { value: "2,000.00" },
                  { value: "7,000.00" },
                ],
              },
            ],
          },
          Summary: {
            // "Total Expenses" — must be SKIPPED (lives on Summary, not read).
            ColData: [{ value: "Total Expenses" }, { value: "6,300.00" }, { value: "1,950.00" }, { value: "8,250.00" }],
          },
        },
      ],
    },
  };
}

/** A plain (non-class) report: 2 columns = [account label, "Total"]. One expense
 *  account. Every parsed row has className null. */
function plainReport() {
  return {
    Header: { ReportName: "ProfitAndLoss" },
    Columns: {
      Column: [
        { ColTitle: "", ColType: "Account" },
        { ColTitle: "Total", ColType: "Money" },
      ],
    },
    Rows: {
      Row: [
        {
          type: "Section",
          group: "Expenses",
          Header: { ColData: [{ value: "Expenses" }, { value: "" }] },
          Rows: {
            Row: [
              {
                type: "Data",
                ColData: [{ value: "Office Supplies", id: "70" }, { value: "125.50" }],
              },
            ],
          },
          Summary: { ColData: [{ value: "Total Expenses" }, { value: "125.50" }] },
        },
      ],
    },
  };
}

// ---------------------------------------------------------------------------
describe("parsePnlExpenses — class-summarized report", () => {
  it("emits one row per (account × non-empty class cell), skipping the Total column", () => {
    const rows = parsePnlExpenses(classReport());
    // Fuel: Truck 1 + Truck 2 (2). Insurance: Truck 1 only (Truck 2 empty) (1).
    // Driver Pay: Truck 1 + Truck 2 (2). Total column skipped throughout. = 5.
    expect(rows).toHaveLength(5);
    // Class column titles become className; the "Total" column never appears.
    expect(rows).toContainEqual({ accountName: "Fuel", className: "Truck 1", amountCents: 100000 });
    expect(rows).toContainEqual({ accountName: "Insurance", className: "Truck 1", amountCents: 30000 });
    expect(rows.some((r) => r.className === "Total")).toBe(false);
  });

  it("parses NEGATIVE amounts (QBO credits/refunds in expense accounts)", () => {
    const rows = parsePnlExpenses(classReport());
    expect(rows).toContainEqual({ accountName: "Fuel", className: "Truck 2", amountCents: -5000 });
  });

  it("skips EMPTY-string cells ($0/absent) — no zero-amount row for them", () => {
    const rows = parsePnlExpenses(classReport());
    // Insurance had an empty Truck 2 cell — no Insurance/Truck 2 row is emitted.
    expect(rows.some((r) => r.accountName === "Insurance" && r.className === "Truck 2")).toBe(false);
  });

  it("skips the 'Total Expenses' summary row (it lives on Summary, never read as a leaf)", () => {
    const rows = parsePnlExpenses(classReport());
    expect(rows.some((r) => r.accountName === "Total Expenses")).toBe(false);
  });

  it("stores the Driver Pay account too (the cache is a FAITHFUL mirror — exclusion is at read time)", () => {
    const rows = parsePnlExpenses(classReport());
    expect(rows.some((r) => r.accountName === DRIVER_PAY_ACCOUNT_NAME)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe("parsePnlExpenses — plain (non-class) report", () => {
  it("emits one row per account with className null", () => {
    const rows = parsePnlExpenses(plainReport());
    expect(rows).toEqual([{ accountName: "Office Supplies", className: null, amountCents: 12550 }]);
  });
});

// ---------------------------------------------------------------------------
describe("parsePnlExpenses — defensive / empty / garbage", () => {
  it("returns [] for a report with NO Expenses section (a realm with zero expenses)", () => {
    const noExpenses = {
      Columns: { Column: [{ ColTitle: "" }, { ColTitle: "Total" }] },
      Rows: {
        Row: [
          {
            type: "Section",
            group: "Income",
            Header: { ColData: [{ value: "Income" }, { value: "" }] },
            Rows: { Row: [{ type: "Data", ColData: [{ value: "Sales" }, { value: "999.00" }] }] },
          },
        ],
      },
    };
    expect(parsePnlExpenses(noExpenses)).toEqual([]);
  });

  it("returns [] for undefined / null / empty / structurally-missing input", () => {
    expect(parsePnlExpenses(undefined)).toEqual([]);
    expect(parsePnlExpenses(null)).toEqual([]);
    expect(parsePnlExpenses({})).toEqual([]);
    expect(parsePnlExpenses({ Rows: {} })).toEqual([]);
    expect(parsePnlExpenses({ Rows: { Row: [] } })).toEqual([]);
  });

  it("detects the Expenses section by Header label when `group` is absent (Intuit inconsistency)", () => {
    const byLabel = {
      Columns: { Column: [{ ColTitle: "" }, { ColTitle: "Total" }] },
      Rows: {
        Row: [
          {
            type: "Section",
            // no `group` — only the Header label says Expenses
            Header: { ColData: [{ value: "Expenses" }, { value: "" }] },
            Rows: { Row: [{ type: "Data", ColData: [{ value: "Rent" }, { value: "800.00" }] }] },
          },
        ],
      },
    };
    expect(parsePnlExpenses(byLabel)).toEqual([{ accountName: "Rent", className: null, amountCents: 80000 }]);
  });

  it("THROWS MoneyError on a present, non-empty, non-numeric expense cell (C-5 — never coerce to $0)", () => {
    const garbage = {
      Columns: { Column: [{ ColTitle: "" }, { ColTitle: "Total" }] },
      Rows: {
        Row: [
          {
            type: "Section",
            group: "Expenses",
            Header: { ColData: [{ value: "Expenses" }] },
            Rows: { Row: [{ type: "Data", ColData: [{ value: "Fuel" }, { value: "N/A" }] }] },
          },
        ],
      },
    };
    expect(() => parsePnlExpenses(garbage)).toThrow(MoneyError);
  });

  it("recurses into nested sub-account sections and skips their sub-total Summary rows", () => {
    const nested = {
      Columns: { Column: [{ ColTitle: "" }, { ColTitle: "Total" }] },
      Rows: {
        Row: [
          {
            type: "Section",
            group: "Expenses",
            Header: { ColData: [{ value: "Expenses" }] },
            Rows: {
              Row: [
                // A parent account with children (a nested Section) + its own Summary.
                {
                  type: "Section",
                  Header: { ColData: [{ value: "Vehicle" }] },
                  Rows: {
                    Row: [
                      { type: "Data", ColData: [{ value: "Fuel" }, { value: "100.00" }] },
                      { type: "Data", ColData: [{ value: "Tires" }, { value: "200.00" }] },
                    ],
                  },
                  Summary: { ColData: [{ value: "Total Vehicle" }, { value: "300.00" }] },
                },
              ],
            },
          },
        ],
      },
    };
    const rows = parsePnlExpenses(nested);
    expect(rows).toEqual([
      { accountName: "Fuel", className: null, amountCents: 10000 },
      { accountName: "Tires", className: null, amountCents: 20000 },
    ]);
    // The "Total Vehicle" sub-total is NOT emitted.
    expect(rows.some((r) => r.accountName === "Total Vehicle")).toBe(false);
  });

  it("tolerates the `Columns.Col` spelling (docs) as well as `Columns.Column` (live API)", () => {
    const colSpelling = {
      Columns: { Col: [{ ColTitle: "" }, { ColTitle: "Total" }] },
      Rows: {
        Row: [
          {
            type: "Section",
            group: "Expenses",
            Header: { ColData: [{ value: "Expenses" }] },
            Rows: { Row: [{ type: "Data", ColData: [{ value: "Rent" }, { value: "800.00" }] }] },
          },
        ],
      },
    };
    expect(parsePnlExpenses(colSpelling)).toEqual([{ accountName: "Rent", className: null, amountCents: 80000 }]);
  });
});

// ---------------------------------------------------------------------------
const PERIOD_START = new Date("2026-07-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-07-31T23:59:59.999Z");

describe("pullExpensesForPeriod — replace-on-refresh + dormant", () => {
  it("is a no-op when QBO is not configured (dormant)", async () => {
    isQboConfigured.mockReturnValue(false);
    const res = await pullExpensesForPeriod("org1", PERIOD_START, PERIOD_END);
    expect(res).toEqual({ rows: 0 });
    expect(qboFetch).not.toHaveBeenCalled();
    expect(expenseDeleteMany).not.toHaveBeenCalled();
  });

  it("deletes the period's rows THEN createMany the parsed set (same tx, replace semantics)", async () => {
    qboFetch.mockResolvedValue(plainReport());
    const res = await pullExpensesForPeriod("org1", PERIOD_START, PERIOD_END);

    expect(res).toEqual({ rows: 1 });
    // The report was requested by-Class + Accrual over the exact date range.
    const path = String(qboFetch.mock.calls[0][1]);
    expect(path).toContain("/reports/ProfitAndLoss");
    expect(path).toContain("start_date=2026-07-01");
    expect(path).toContain("end_date=2026-07-31");
    expect(path).toContain("summarize_column_by=Classes");
    expect(path).toContain("accounting_method=Accrual");
    // F-A: the advisory xact lock is taken BEFORE the delete (serializes
    // concurrent same-period replaces — see pullExpensesForPeriod).
    expect(txExecuteRaw).toHaveBeenCalledTimes(1);
    expect(txExecuteRaw.mock.invocationCallOrder[0]).toBeLessThan(
      expenseDeleteMany.mock.invocationCallOrder[0]
    );
    // deleteMany scoped to org + exact period, THEN createMany the parsed rows.
    expect(expenseDeleteMany).toHaveBeenCalledWith({
      where: { orgId: "org1", periodStart: PERIOD_START, periodEnd: PERIOD_END },
    });
    expect(expenseCreateMany).toHaveBeenCalledTimes(1);
    const created = (expenseCreateMany.mock.calls[0][0] as { data: Array<Record<string, unknown>> }).data;
    expect(created[0]).toEqual({
      orgId: "org1",
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      accountName: "Office Supplies",
      className: null,
      amountCents: 12550,
    });
  });

  it("deletes but does NOT createMany when the report has zero expense rows (clears a stale period)", async () => {
    qboFetch.mockResolvedValue({ Rows: { Row: [] } }); // no Expenses section
    const res = await pullExpensesForPeriod("org1", PERIOD_START, PERIOD_END);
    expect(res).toEqual({ rows: 0 });
    expect(expenseDeleteMany).toHaveBeenCalledTimes(1);
    expect(expenseCreateMany).not.toHaveBeenCalled();
  });

  it("captures to Sentry and RETHROWS on a QBO fetch failure (caller decides)", async () => {
    qboFetch.mockRejectedValue(new Error("QBO 500"));
    await expect(pullExpensesForPeriod("org1", PERIOD_START, PERIOD_END)).rejects.toThrow("QBO 500");
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "qbo.pullExpenses" })
    );
  });

  it("propagates a MoneyError from a garbage cell (does not swallow corrupt data)", async () => {
    qboFetch.mockResolvedValue({
      Columns: { Column: [{ ColTitle: "" }, { ColTitle: "Total" }] },
      Rows: {
        Row: [
          {
            type: "Section",
            group: "Expenses",
            Header: { ColData: [{ value: "Expenses" }] },
            Rows: { Row: [{ type: "Data", ColData: [{ value: "Fuel" }, { value: "oops" }] }] },
          },
        ],
      },
    });
    await expect(pullExpensesForPeriod("org1", PERIOD_START, PERIOD_END)).rejects.toBeInstanceOf(MoneyError);
    expect(expenseCreateMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe("syncQboExpenses — two periods, isolation, never throws", () => {
  it("pulls the current AND previous month (two periods)", async () => {
    qboFetch.mockResolvedValue(plainReport());
    const res = await syncQboExpenses("org1", new Date("2026-07-15T12:00:00.000Z"));
    expect(res).toEqual({ pulled: 2, failed: 0 });
    // Two report fetches, one per month.
    expect(qboFetch).toHaveBeenCalledTimes(2);
    const paths = qboFetch.mock.calls.map((c) => String(c[1]));
    // Current month = July 2026.
    expect(paths.some((p) => p.includes("start_date=2026-07-01") && p.includes("end_date=2026-07-31"))).toBe(true);
    // Previous month = June 2026 (30 days).
    expect(paths.some((p) => p.includes("start_date=2026-06-01") && p.includes("end_date=2026-06-30"))).toBe(true);
  });

  it("one failed month does NOT kill the other (per-period try/catch)", async () => {
    // First period (current month) fetch throws; second (prior month) succeeds.
    qboFetch.mockRejectedValueOnce(new Error("QBO down for July")).mockResolvedValueOnce(plainReport());
    const res = await syncQboExpenses("org1", new Date("2026-07-15T12:00:00.000Z"));
    expect(res).toEqual({ pulled: 1, failed: 1 });
  });

  it("NEVER rejects to the cron even when both periods fail", async () => {
    qboFetch.mockRejectedValue(new Error("QBO totally down"));
    await expect(syncQboExpenses("org1", new Date("2026-07-15T12:00:00.000Z"))).resolves.toEqual({
      pulled: 0,
      failed: 2,
    });
  });

  it("month-boundary math handles the YEAR rollover (Jan → prev = Dec of last year)", async () => {
    qboFetch.mockResolvedValue(plainReport());
    await syncQboExpenses("org1", new Date("2026-01-15T12:00:00.000Z"));
    const paths = qboFetch.mock.calls.map((c) => String(c[1]));
    // Current = Jan 2026.
    expect(paths.some((p) => p.includes("start_date=2026-01-01") && p.includes("end_date=2026-01-31"))).toBe(true);
    // Previous = Dec 2025 (year rolled back).
    expect(paths.some((p) => p.includes("start_date=2025-12-01") && p.includes("end_date=2025-12-31"))).toBe(true);
  });

  it("is a dormant no-op (both periods return rows:0) when QBO isn't configured — still never throws", async () => {
    isQboConfigured.mockReturnValue(false);
    const res = await syncQboExpenses("org1", new Date("2026-07-15T12:00:00.000Z"));
    expect(res).toEqual({ pulled: 2, failed: 0 }); // both "succeed" as no-ops
    expect(qboFetch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe("getExpenseSummary — aggregation + Driver Pay exclusion", () => {
  const FROM = new Date("2026-07-01T00:00:00.000Z");
  const TO = new Date("2026-07-31T23:59:59.999Z");
  const FETCHED_OLD = new Date("2026-07-10T00:00:00.000Z");
  const FETCHED_NEW = new Date("2026-07-20T00:00:00.000Z");

  it("aggregates by account and by class, sums the total, and reports the freshest fetch", async () => {
    expenseFindMany.mockResolvedValue([
      { accountName: "Fuel", className: "Truck 1", amountCents: 100000, fetchedAt: FETCHED_OLD },
      { accountName: "Fuel", className: "Truck 2", amountCents: 50000, fetchedAt: FETCHED_NEW },
      { accountName: "Insurance", className: "Truck 1", amountCents: 30000, fetchedAt: FETCHED_OLD },
    ]);

    const summary = await getExpenseSummary("org1", FROM, TO);

    expect(summary.totalCents).toBe(180000);
    expect(summary.driverPayExcludedCents).toBe(0);
    expect(summary.byAccount).toContainEqual({ accountName: "Fuel", amountCents: 150000 });
    expect(summary.byAccount).toContainEqual({ accountName: "Insurance", amountCents: 30000 });
    expect(summary.byClass).toContainEqual({ className: "Truck 1", amountCents: 130000 });
    expect(summary.byClass).toContainEqual({ className: "Truck 2", amountCents: 50000 });
    expect(summary.freshestFetchAt).toEqual(FETCHED_NEW);
    // Overlap filter passed to the DB (period intersects [from,to]).
    expect(expenseFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org1",
          periodStart: { lte: TO },
          periodEnd: { gte: FROM },
        }),
      })
    );
  });

  it("EXCLUDES the Driver Pay account from every aggregate but reports driverPayExcludedCents", async () => {
    expenseFindMany.mockResolvedValue([
      { accountName: "Fuel", className: "Truck 1", amountCents: 100000, fetchedAt: FETCHED_NEW },
      { accountName: DRIVER_PAY_ACCOUNT_NAME, className: "Truck 1", amountCents: 500000, fetchedAt: FETCHED_NEW },
      { accountName: DRIVER_PAY_ACCOUNT_NAME, className: "Truck 2", amountCents: 200000, fetchedAt: FETCHED_NEW },
    ]);

    const summary = await getExpenseSummary("org1", FROM, TO);

    // Driver Pay never appears in byAccount / byClass / totalCents.
    expect(summary.byAccount).toEqual([{ accountName: "Fuel", amountCents: 100000 }]);
    expect(summary.byClass).toEqual([{ className: "Truck 1", amountCents: 100000 }]);
    expect(summary.totalCents).toBe(100000);
    // …but the excluded driver-pay sum is reported for transparency.
    expect(summary.driverPayExcludedCents).toBe(700000);
  });

  it("returns the empty shape (zeros + null fetch) when the cache is empty", async () => {
    expenseFindMany.mockResolvedValue([]);
    const summary = await getExpenseSummary("org1", FROM, TO);
    expect(summary).toEqual({
      byAccount: [],
      byClass: [],
      totalCents: 0,
      driverPayExcludedCents: 0,
      freshestFetchAt: null,
    });
  });
});

describe("getExpenseCacheCoverage — org-wide synced span (P-C.2)", () => {
  it("populated cache → min periodStart / max periodEnd", async () => {
    const oldest = new Date("2025-12-01T00:00:00Z");
    const newest = new Date("2026-01-31T23:59:59.999Z");
    expenseAggregate.mockResolvedValue({ _min: { periodStart: oldest }, _max: { periodEnd: newest } });
    const cov = await getExpenseCacheCoverage("org1");
    expect(cov).toEqual({ oldestPeriodStart: oldest, newestPeriodEnd: newest });
    // Scoped to the org (defense-in-depth on top of RLS).
    expect(expenseAggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: "org1" } })
    );
  });

  it("empty cache → nulls (both bounds)", async () => {
    expenseAggregate.mockResolvedValue({ _min: { periodStart: null }, _max: { periodEnd: null } });
    const cov = await getExpenseCacheCoverage("org1");
    expect(cov).toEqual({ oldestPeriodStart: null, newestPeriodEnd: null });
  });
});

describe("countExpenseMonthsCovered — distinct cached months in a window (FIX B)", () => {
  it("counts DISTINCT periodStart rows over the interval-overlap filter", async () => {
    expenseFindMany.mockResolvedValue([
      { periodStart: new Date("2026-01-01T00:00:00Z") },
      { periodStart: new Date("2026-02-01T00:00:00Z") },
    ]);
    const from = new Date("2026-01-01T00:00:00Z");
    const to = new Date("2026-03-31T23:59:59.999Z");
    const n = await countExpenseMonthsCovered("org1", from, to);
    expect(n).toBe(2);
    // The query must be org-scoped, overlap-filtered, and DISTINCT on periodStart
    // (the cache holds many rows per month — one per account×class cell).
    expect(expenseFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: "org1", periodStart: { lte: to }, periodEnd: { gte: from } },
        distinct: ["periodStart"],
      })
    );
  });

  it("empty cache for the window → 0", async () => {
    expenseFindMany.mockResolvedValue([]);
    const n = await countExpenseMonthsCovered(
      "org1",
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-01-31T23:59:59.999Z")
    );
    expect(n).toBe(0);
  });
});
