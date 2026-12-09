/**
 * Unit tests for the PURE week/filter/total helpers extracted from
 * billing-view.tsx when the stacked-per-week tables collapsed into ONE table.
 * These are the logic that used to be embedded in groupByWeek + the render-time
 * filter/subtotal; moving them out lets us prove:
 *
 *   - week bucketing keys on the UTC week-start day NUMBER (so the new "Week"
 *     COLUMN sorts numerically, the way the old numeric grouping key did — not
 *     lexically, which scrambled year/month boundaries), with the same
 *     pickup → dispatch → createdAt fallback the stacked grouping used;
 *   - weekLabel is UTC-pinned (no local-zone drift);
 *   - the page-local search matches customerName AND loadNumber, case-insensitively;
 *   - the unpaid total sums grossRate in integer CENTS and excludes Paid loads.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import type { Load } from "@/lib/hooks/use-loads";
import {
  weekStartDayNumber,
  weekLabel,
  filterLoads,
  openBillingHistory,
  unpaidTotalCents,
  excludeCod,
} from "@/components/billing-view";

describe("invoice-readiness cache coherence", () => {
  it("offers a direct Billing refresh after a public inspection is signed (C-4)", () => {
    const source = readFileSync("src/components/billing-view.tsx", "utf8");
    expect(source).toContain('aria-label="Refresh invoice readiness"');
    expect(source).toContain("onClick={() => void refetchLoads()}");
  });
});

/** Build a minimal Load fixture — only the fields the pure helpers read; the
 *  rest are irrelevant to these functions, so cast a partial. */
function load(partial: Partial<Load>): Load {
  return partial as Load;
}

describe("openBillingHistory", () => {
  it("targets the same load in the expanded history and drawer state", () => {
    const calls: string[] = [];
    const setHistoryLoadId = vi.fn((id: string) => calls.push(`history:${id}`));
    const setDrawerLoadId = vi.fn((id: string) => calls.push(`drawer:${id}`));

    openBillingHistory("load-42", setHistoryLoadId, setDrawerLoadId);

    expect(setHistoryLoadId).toHaveBeenCalledWith("load-42");
    expect(setDrawerLoadId).toHaveBeenCalledWith("load-42");
    expect(calls).toEqual(["history:load-42", "drawer:load-42"]);
  });
});

// 2026-06-24 is a Wednesday (UTC). dayNumberUTC = floor(ms / 86_400_000). The
// week start (Sun-anchored) is 2026-06-21.
const WED = "2026-06-24T00:00:00.000Z";
const DAY_MS = 86_400_000;
const wedDayNum = Math.floor(Date.parse(WED) / DAY_MS);
const wedWeekStart = wedDayNum - new Date(WED).getUTCDay(); // Wed = day 3

describe("weekStartDayNumber", () => {
  it("keys on the UTC Sunday-anchored week start (numeric, not a string)", () => {
    const wk = weekStartDayNumber(load({ pickupDate: WED, createdAt: WED }));
    expect(typeof wk).toBe("number");
    expect(wk).toBe(wedWeekStart);
    // 2026-06-21 is the Sunday of that week (formatDateUTC's default en-US
    // numeric form).
    expect(weekLabel(wk)).toContain("6/21/2026");
  });

  it("groups every day of one Sun–Sat week under ONE key", () => {
    const sun = "2026-06-21T12:00:00.000Z";
    const sat = "2026-06-27T23:00:00.000Z";
    expect(weekStartDayNumber(load({ pickupDate: sun, createdAt: sun }))).toBe(
      weekStartDayNumber(load({ pickupDate: sat, createdAt: sat }))
    );
  });

  it("puts the next Sunday into a DIFFERENT (higher) week key", () => {
    const thisWeek = weekStartDayNumber(load({ pickupDate: WED, createdAt: WED }));
    const nextSun = "2026-06-28T00:00:00.000Z";
    const next = weekStartDayNumber(load({ pickupDate: nextSun, createdAt: nextSun }));
    expect(next).toBeGreaterThan(thisWeek);
    expect(next - thisWeek).toBe(7);
  });

  it("falls back pickupDate → dispatchDate → createdAt", () => {
    const viaDispatch = weekStartDayNumber(
      load({ pickupDate: null, dispatchDate: WED, createdAt: "2020-01-01T00:00:00Z" })
    );
    const viaCreated = weekStartDayNumber(
      load({ pickupDate: null, dispatchDate: null, createdAt: WED })
    );
    expect(viaDispatch).toBe(wedWeekStart);
    expect(viaCreated).toBe(wedWeekStart);
  });

  it("falls back to createdAt when the effective date is unparseable", () => {
    const wk = weekStartDayNumber(
      load({ pickupDate: "not-a-date", createdAt: WED })
    );
    expect(wk).toBe(wedWeekStart);
  });
});

describe("weekLabel", () => {
  it("renders a UTC-pinned Sun–Sat range (no local drift)", () => {
    const label = weekLabel(wedWeekStart);
    expect(label).toBe("6/21/2026 - 6/27/2026");
  });
});

describe("filterLoads", () => {
  const rows = [
    load({ customerName: "Acme Freight", loadNumber: "L-1001" }),
    load({ customerName: "Beta Logistics", loadNumber: "L-1002" }),
    load({ customerName: "Zenith Hauling", loadNumber: "L-1003" }),
  ];

  it("returns the same array reference when the query is empty", () => {
    expect(filterLoads(rows, "")).toBe(rows);
  });

  it("matches customerName case-insensitively", () => {
    const out = filterLoads(rows, "acme");
    expect(out).toHaveLength(1);
    expect(out[0].customerName).toBe("Acme Freight");
  });

  it("matches loadNumber", () => {
    const out = filterLoads(rows, "L-1003");
    expect(out).toHaveLength(1);
    expect(out[0].customerName).toBe("Zenith Hauling");
  });

  it("tolerates null customerName / loadNumber", () => {
    // customerName is typed non-null on Load, but real rows have carried null on
    // the loosest read paths; cast a bare object to prove the helper's ?? guards
    // don't throw on it.
    const nullish = { customerName: null, loadNumber: null } as unknown as Load;
    const withNulls = [nullish, ...rows];
    expect(() => filterLoads(withNulls, "acme")).not.toThrow();
    expect(filterLoads(withNulls, "acme")).toHaveLength(1);
  });
});

describe("unpaidTotalCents", () => {
  it("sums grossRate in integer cents, excluding Paid loads", () => {
    const rows = [
      load({ financials: { grossRate: 100000, invoiceStatus: "Pending" } as Load["financials"] }),
      load({ financials: { grossRate: 90000, invoiceStatus: "Sent" } as Load["financials"] }),
      load({ financials: { grossRate: 250000, invoiceStatus: "Paid" } as Load["financials"] }),
    ];
    // 100000 + 90000, the Paid 250000 excluded.
    expect(unpaidTotalCents(rows)).toBe(190000);
  });

  it("treats a missing financials/grossRate as 0 (still counted as unpaid)", () => {
    const rows = [
      load({ financials: null }),
      load({ financials: { grossRate: 5000, invoiceStatus: "Pending" } as Load["financials"] }),
    ];
    expect(unpaidTotalCents(rows)).toBe(5000);
  });

  it("returns 0 for an empty set", () => {
    expect(unpaidTotalCents([])).toBe(0);
  });

  it("preserves issued debt when the load is cancelled", () => {
    // Operational cancellation preserves issued invoice debt.
    const rows = [
      load({ status: "Delivered", financials: { grossRate: 100000, invoiceStatus: "Sent" } as Load["financials"] }),
      load({ status: "Cancelled", financials: { grossRate: 500000, invoiceStatus: "Overdue" } as Load["financials"] }),
    ];
    expect(unpaidTotalCents(rows)).toBe(600000); // Issued debt survives cancellation
  });

  it("excludes COD loads (owner rule, locked): cash collected at delivery never sits on the AR book", () => {
    const rows = [
      load({ status: "Delivered", paymentMethod: "BILL", financials: { grossRate: 100000, invoiceStatus: "Sent" } as Load["financials"] }),
      load({ status: "Delivered", paymentMethod: "COD", financials: { grossRate: 65000, invoiceStatus: "Pending" } as Load["financials"] }),
    ];
    expect(unpaidTotalCents(rows)).toBe(100000); // the $650 COD load is gone
  });

  it("uses the measured open balance for a partially resolved invoice", () => {
    const rows = [load({
      status: "Delivered",
      paymentMethod: "BILL",
      financials: {
        grossRate: 100000,
        paidAmountCents: 60000,
        writeOffCents: 5000,
        invoiceStatus: "Sent",
      } as Load["financials"],
    })];
    expect(unpaidTotalCents(rows)).toBe(35000);
  });
});

describe("excludeCod", () => {
  it("removes COD loads from the row set (Billing table dataset + Loads-count tile share this exclusion)", () => {
    const bill = load({ id: "l1", paymentMethod: "BILL" });
    const cod = load({ id: "l2", paymentMethod: "COD" });
    expect(excludeCod([bill, cod])).toEqual([bill]);
  });

  it("keeps a BILL load and an empty set stays empty", () => {
    expect(excludeCod([])).toEqual([]);
    const bill = load({ id: "l1", paymentMethod: "BILL" });
    expect(excludeCod([bill])).toEqual([bill]);
  });

  it("does not mutate the input array", () => {
    const rows = [load({ id: "l1", paymentMethod: "COD" })];
    const out = excludeCod(rows);
    expect(out).not.toBe(rows);
    expect(rows).toHaveLength(1); // original untouched
  });
});
