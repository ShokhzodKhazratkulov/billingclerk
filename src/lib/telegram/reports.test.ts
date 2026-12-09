import { describe, it, expect, vi } from "vitest";

// reports.ts imports the prisma client at module scope (which builds a pg Pool).
// We never hit the DB in these unit tests — only the pure date helpers — so stub
// the db module to keep the import side-effect-free.
vi.mock("@/lib/db", () => ({ default: {} }));

import {
  dayNumberUTC,
  resolveRange,
  unbilledRichHtml,
  overdueRichHtml,
  revenueRichHtml,
  unbilledText,
  overdueText,
  overdueRows,
  unbilledRows,
  loadMargin,
} from "./reports";
import { RICH_TABLE_MAX_ROWS } from "@/lib/telegram/format";

describe("dayNumberUTC", () => {
  it("is stable within a calendar day regardless of time", () => {
    const morning = new Date("2026-06-28T00:00:00Z");
    const night = new Date("2026-06-28T23:59:59Z");
    expect(dayNumberUTC(morning)).toBe(dayNumberUTC(night));
  });
  it("increments by 1 across a UTC day boundary", () => {
    const a = new Date("2026-06-28T12:00:00Z");
    const b = new Date("2026-06-29T12:00:00Z");
    expect(dayNumberUTC(b) - dayNumberUTC(a)).toBe(1);
  });
});

describe("resolveRange", () => {
  it("honors an explicit ISO window", () => {
    const r = resolveRange({ from: "2026-06-01", to: "2026-06-15" });
    expect(r.gte.toISOString().slice(0, 10)).toBe("2026-06-01");
    // 'to' is inclusive through end-of-day
    expect(r.lte.toISOString().slice(0, 10)).toBe("2026-06-15");
    expect(r.lte.getUTCHours()).toBe(23);
  });
  it("defaults to this_week when no range given", () => {
    const r = resolveRange(null);
    expect(r.label).toBe("this week");
    expect(r.gte.getTime()).toBeLessThanOrEqual(r.lte.getTime());
  });
  it("resolves keyword ranges to a valid ordered window", () => {
    for (const keyword of ["today", "yesterday", "this_week", "last_week", "this_month", "last_month"]) {
      const r = resolveRange({ keyword });
      expect(r.gte.getTime()).toBeLessThanOrEqual(r.lte.getTime());
      expect(typeof r.label).toBe("string");
    }
  });
});

describe("rich report builders", () => {
  const unbilledRow = (i: number) => ({
    loadId: `cld${i}`,
    loadRef: `L${i}`,
    customerName: `Broker & Sons <${i}>`,
    grossRate: 123_456,
    deliveryDate: new Date("2026-07-01T12:00:00Z"),
  });
  const overdueRow = (i: number) => ({
    loadRef: `L${i}`,
    loadId: `id${i}`,
    customerName: `A_B *Logistics* ${i}`,
    grossRate: 50_000,
    daysLate: i + 1,
  });

  it("unbilledRichHtml escapes dynamic cells and renders a table", () => {
    const html = unbilledRichHtml([unbilledRow(1)]);
    expect(html).toContain("<table bordered striped>");
    expect(html).toContain("Broker &amp; Sons &lt;1&gt;");
    expect(html).not.toContain("Broker & Sons <1>");
    expect(html).toContain("$1,234.56");
    expect(html).toContain("2026-07-01");
  });

  it("unbilledRichHtml caps rows and says how many were dropped", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS + 25 }, (_, i) => unbilledRow(i));
    const html = unbilledRichHtml(rows);
    expect((html.match(/<tr>/g) ?? []).length).toBe(RICH_TABLE_MAX_ROWS + 1); // + header row
    expect(html).toContain("and 25 more");
  });

  it("overdueRichHtml renders most-late rows with totals", () => {
    const html = overdueRichHtml([overdueRow(6), overdueRow(2)]);
    expect(html).toContain("<h2>⏰ Overdue invoices</h2>");
    expect(html).toContain("7d");
    expect(html).toContain("$1,000.00"); // 2 × $500.00 total
  });

  it("revenueRichHtml renders the three metrics", () => {
    const html = revenueRichHtml({
      label: "this week",
      count: 3,
      gross: 300_000,
      net: 90_000,
      tripCount: 1,
      incompleteTripCount: 0,
    });
    expect(html).toContain("Revenue &amp; contribution — this week");
    expect(html).toContain("$3,000.00");
    expect(html).toContain("$900.00");
  });

  it("refuses a per-load margin for a Trip child and links the Trip", async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: "load_1",
        loadNumber: "L-1",
        customerName: "Broker",
        origin: "Dallas",
        destination: "Miami",
        status: "Delivered",
        financials: {
          grossRate: 100_000,
          driverPay: 70_000,
          netProfit: 30_000,
          invoiceStatus: "Sent",
        },
        compensation: null,
        tripLoads: [
          {
            trip: {
              id: "trip_1",
              tripNumber: "TRIP-000001",
              status: "Completed",
            },
          },
        ],
      },
    ]);

    const text = await loadMargin("L-1", "org_1", { load: { findMany } } as never);
    expect(text).toContain("Gross revenue: $1,000.00");
    expect(text).toContain("calculated once");
    expect(text).toContain("Trip TRIP-000001");
    expect(text).not.toContain("Driver pay: $700.00");
    expect(text).not.toContain("Net profit");
  });

  it("renders unknown Trip contribution as awaiting confirmation", () => {
    const html = revenueRichHtml({
      label: "this month",
      count: 2,
      gross: 200_000,
      net: null,
      tripCount: 1,
      incompleteTripCount: 1,
    });
    expect(html).toContain("Awaiting 1 Trip pay confirmation");
    expect(html).not.toContain("$0.00");
  });

  it("plain text renders stay escaped (fallback path)", () => {
    expect(unbilledText([unbilledRow(1)])).toContain("Broker &amp; Sons &lt;1&gt;");
    expect(overdueText([overdueRow(1)])).toContain("A_B *Logistics* 1"); // HTML mode: Markdown chars stay literal
  });

  it("money columns are right-aligned in rich tables", () => {
    expect(unbilledRichHtml([unbilledRow(1)])).toContain('<td align="right">$1,234.56</td>');
    expect(overdueRichHtml([overdueRow(1)])).toContain('<td align="right">$500.00</td>');
  });

  it("plain text twins cap rows like the rich tables (digest surfaces)", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS + 7 }, (_, i) => unbilledRow(i));
    const text = unbilledText(rows);
    expect(text).toContain(`${RICH_TABLE_MAX_ROWS + 7} load(s)`); // true total stays
    expect(text).toContain("and 7 more");
    expect((text.match(/• /g) ?? []).length).toBe(RICH_TABLE_MAX_ROWS);
  });

  it("paginates by offset with a window note and a deep link (T1)", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS * 2 + 3 }, (_, i) => unbilledRow(i));
    const page2 = unbilledRichHtml(rows, RICH_TABLE_MAX_ROWS);
    expect(page2).toContain(`Showing ${RICH_TABLE_MAX_ROWS + 1}–${RICH_TABLE_MAX_ROWS * 2} of ${rows.length}`);
    expect(page2).toContain(`L${RICH_TABLE_MAX_ROWS}`); // first row of page 2
    expect(page2).not.toContain(">L0<"); // page 1 rows absent
    expect(page2).toContain('href="https://haulspan.app/billing"');
    const lastPage = unbilledRichHtml(rows, RICH_TABLE_MAX_ROWS * 2);
    expect(lastPage).not.toContain("more —"); // nothing beyond the last page
  });

  it("todayRichHtml renders collapsible sections, urgent one open", async () => {
    const { todayRichHtml } = await import("./reports");
    const html = todayRichHtml({
      overdue: [{ loadRef: "L1", loadId: "c1", customerName: "A", grossRate: 1000, daysLate: 3 }],
      unbilled: [unbilledRow(1)],
      stuck: ["🟠 Pending — X: load 9"],
    });
    expect(html).toContain("<details open><summary>⏰ 1 overdue");
    expect(html).toContain("<details><summary>🧾 1 delivered, not invoiced");
    expect(html).toContain("<details><summary>🟠 1 stuck");
    expect(todayRichHtml({ overdue: [], unbilled: [], stuck: [] })).toContain("All clear");
  });
});

/**
 * Consumer-sweep regression pin (Phase C): once the daily cron auto-derives
 * invoiceStatus="Overdue", a long-past-due row carries "Overdue" instead of
 * "Invoiced". overdueRows() previously filtered on "Invoiced" ALONE — which would
 * have silently EMPTIED this digest of exactly the most-overdue invoices. It now
 * filters on the billed-unpaid set (Invoiced|Sent|Overdue). These tests capture
 * the WHERE it sends to Prisma and prove a status-"Overdue" row is included.
 */
describe("overdueRows — billed-unpaid status set (Phase C consumer sweep)", () => {
  // A dueDate 20 days in the past so daysLate > 0 for all rows.
  const past = new Date(Date.now() - 20 * 86_400_000).toISOString();

  function fakeDb(rows: unknown[]) {
    const findMany = vi.fn().mockResolvedValue(rows);
    return { db: { load: { findMany } } as never, findMany };
  }

  it("selects Invoiced|Sent|Overdue (NOT Invoiced alone) with paidDate:null", async () => {
    const { db, findMany } = fakeDb([]);
    await overdueRows("orgA", db);
    const where = (findMany.mock.calls[0][0] as { where: { financials: { invoiceStatus: { in: string[] }; paidDate: null } } }).where;
    expect(where.financials.invoiceStatus).toEqual({ in: ["Invoiced", "Sent", "Overdue"] });
    expect(where.financials.paidDate).toBe(null);
  });

  it("includes a status-'Overdue' past-due row in the returned rows", async () => {
    const { db } = fakeDb([
      {
        id: "c1",
        loadNumber: "L-1",
        customerName: "Acme",
        financials: { grossRate: 1000, dueDate: past, invoiceStatus: "Overdue", paidDate: null },
      },
    ]);
    const rows = await overdueRows("orgA", db);
    expect(rows).toHaveLength(1);
    expect(rows[0].loadRef).toBe("L-1");
    expect(rows[0].daysLate).toBeGreaterThan(0);
  });
});

/**
 * Consumer-sweep regression pin #2 (review FIX E): unbilledRows is the
 * "delivered but NOT invoiced" digest (the #1 cash-leak signal, with a /invoice
 * prompt). Its old exclusion literal was [Invoiced, Paid] — once the cron
 * derives "Overdue" from Invoiced/Sent, a billed past-due Delivered load
 * carries "Overdue" and would have been reported as NOT invoiced (false
 * cash-leak signal + double-invoice nudge on an already-numbered invoice). It
 * must exclude the FULL billed set (Invoiced|Sent|Overdue|Paid) via the shared
 * BILLED_INVOICE_STATUSES — this pins the WHERE it sends to Prisma.
 */
describe("unbilledRows — excludes the FULL billed set (Phase C, review FIX E)", () => {
  it("notIn covers Invoiced|Sent|Overdue|Paid — a status-'Overdue' load can NOT match as unbilled", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { load: { findMany } } as never;
    await unbilledRows("orgA", db);
    const where = (findMany.mock.calls[0][0] as {
      where: { status: string; financials: { invoiceStatus: { notIn: string[] } } };
    }).where;
    expect(where.status).toBe("Delivered");
    const excluded = where.financials.invoiceStatus.notIn;
    expect(excluded).toEqual(["Invoiced", "Sent", "Overdue", "Paid"]);
    // The load-bearing members: a cron-derived Overdue (billed!) and a Sent row
    // must both be excluded from the "not invoiced" digest.
    expect(excluded).toContain("Overdue");
    expect(excluded).toContain("Sent");
  });
});
