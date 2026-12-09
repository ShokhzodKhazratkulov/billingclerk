/**
 * P-BILLING.filters billing-filters — the pure filter predicate for the Billing
 * tab, mirroring dispatch-filters.test.ts's coverage shape: all facets AND
 * together, values within a facet OR, due-date windows via dayNumberUTC.
 */
import { describe, it, expect } from "vitest";
import {
  passesBillingFilters,
  applyBillingFilters,
  billingBrokerOptions,
  billingWeekOptions,
  hasActiveBillingFilters,
  activeBillingFilterCount,
  parseBillingFilters,
  EMPTY_BILLING_FILTERS,
  UNASSIGNED_DRIVER,
  INVOICE_STATUS_OPTIONS,
  type BillingFilters,
  type FilterableBillingLoad,
} from "./billing-filters";
import { weekStartDayNumber } from "./billing-view-helpers";

// A fixed "now": 2026-06-15 is a Monday (UTC) — makes week/month math deterministic.
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0); // Mon Jun 15 2026

const L = (o: Partial<FilterableBillingLoad>): FilterableBillingLoad => ({
  status: "Delivered",
  customerName: "RXO",
  driverId: "drv_1",
  financials: { invoiceStatus: "Pending", dueDate: "2026-06-15" },
  // createdAt is the Week facet's final fallback (weekStartDayNumber:
  // pickupDate → dispatchDate → createdAt) — every fixture needs a valid one
  // so a test that doesn't care about week bucketing never crashes on it.
  createdAt: "2026-06-15T12:00:00.000Z",
  ...o,
});
const F = (o: Partial<BillingFilters>): BillingFilters => ({ ...EMPTY_BILLING_FILTERS, ...o });

describe("empty filters pass everything", () => {
  it("no active filters → every load passes", () => {
    expect(passesBillingFilters(L({}), EMPTY_BILLING_FILTERS, NOW)).toBe(true);
    expect(hasActiveBillingFilters(EMPTY_BILLING_FILTERS)).toBe(false);
    expect(applyBillingFilters([L({}), L({ driverId: null })], EMPTY_BILLING_FILTERS, NOW).length).toBe(2);
  });
});

describe("invoice status facet", () => {
  it("matches a selected status", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Paid", dueDate: null } }), F({ invoiceStatuses: ["Paid"] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Sent", dueDate: null } }), F({ invoiceStatuses: ["Paid"] }), NOW)).toBe(false);
  });
  it("a load with no financials row defaults to Pending (matches the Pending facet)", () => {
    expect(passesBillingFilters(L({ financials: null }), F({ invoiceStatuses: ["Pending"] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: null }), F({ invoiceStatuses: ["Paid"] }), NOW)).toBe(false);
  });
  it("an unknown/garbage status value simply matches nothing selected (never wrongly included)", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "SomeWeirdStatus", dueDate: null } }), F({ invoiceStatuses: ["Paid", "Sent"] }), NOW)).toBe(false);
  });
  it("OR within the facet — either status passes", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Sent", dueDate: null } }), F({ invoiceStatuses: ["Sent", "Paid"] }), NOW)).toBe(true);
  });
  it("exposes the 5 server-contract status options in display order", () => {
    expect(INVOICE_STATUS_OPTIONS).toEqual(["Pending", "Invoiced", "Sent", "Overdue", "Paid"]);
  });
});

describe("broker facet", () => {
  it("exact customerName match", () => {
    expect(passesBillingFilters(L({ customerName: "RXO" }), F({ brokers: ["RXO"] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ customerName: "TQL" }), F({ brokers: ["RXO"] }), NOW)).toBe(false);
  });
});

describe("week facet (replaces the removed Week column)", () => {
  // Sun-anchored weeks: 2026-06-14 (Sun) starts the week containing
  // 2026-06-15 (Mon) — both bucket to weekA. 2026-06-21 (Sun) starts the NEXT
  // week (containing 2026-06-24 Wed) — bucket weekB. weekA !== weekB.
  const weekA = weekStartDayNumber({ createdAt: "2026-06-15T12:00:00.000Z" });
  const weekASameBucket = weekStartDayNumber({ createdAt: "2026-06-14T00:00:00.000Z" });
  const weekB = weekStartDayNumber({ createdAt: "2026-06-24T00:00:00.000Z" });

  it("matches the exact weekStartDayNumber bucket — the single bucketing authority, never a reimplemented range", () => {
    expect(weekASameBucket).toBe(weekA); // sanity: same Sun–Sat week
    expect(weekB).not.toBe(weekA);
    expect(passesBillingFilters(L({ createdAt: "2026-06-15T12:00:00.000Z" }), F({ weeks: [weekA] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ createdAt: "2026-06-14T00:00:00.000Z" }), F({ weeks: [weekA] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ createdAt: "2026-06-24T00:00:00.000Z" }), F({ weeks: [weekA] }), NOW)).toBe(false);
  });

  it("OR within the facet — either selected week passes", () => {
    expect(passesBillingFilters(L({ createdAt: "2026-06-24T00:00:00.000Z" }), F({ weeks: [weekA, weekB] }), NOW)).toBe(true);
  });

  it("a selected week's rows exactly equal the matching-bucket rows (no over/under-match)", () => {
    const rows = [
      L({ customerName: "A", createdAt: "2026-06-15T12:00:00.000Z" }), // weekA
      L({ customerName: "B", createdAt: "2026-06-14T00:00:00.000Z" }), // weekA (same bucket)
      L({ customerName: "C", createdAt: "2026-06-24T00:00:00.000Z" }), // weekB
    ];
    const out = applyBillingFilters(rows, F({ weeks: [weekA] }), NOW);
    expect(out.map((l) => l.customerName)).toEqual(["A", "B"]);
  });

  it("respects pickupDate → dispatchDate → createdAt fallback (via weekStartDayNumber)", () => {
    expect(
      passesBillingFilters(
        L({ pickupDate: null, dispatchDate: "2026-06-24T00:00:00.000Z", createdAt: "2020-01-01T00:00:00Z" }),
        F({ weeks: [weekB] }),
        NOW
      )
    ).toBe(true);
  });

  it("billingWeekOptions: distinct buckets, newest first", () => {
    const rows = [
      L({ createdAt: "2026-06-15T12:00:00.000Z" }),
      L({ createdAt: "2026-06-14T00:00:00.000Z" }), // same bucket as above
      L({ createdAt: "2026-06-24T00:00:00.000Z" }),
    ];
    expect(billingWeekOptions(rows)).toEqual([weekB, weekA]);
  });
});

describe("delivered-not-billed preset", () => {
  it("requires Delivered and exactly the Pending invoice lifecycle", () => {
    const preset = F({ deliveredNotBilled: true });
    expect(passesBillingFilters(L({ status: "Delivered", financials: { invoiceStatus: "Pending", dueDate: null } }), preset, NOW)).toBe(true);
    expect(passesBillingFilters(L({ status: "InTransit", financials: { invoiceStatus: "Pending", dueDate: null } }), preset, NOW)).toBe(false);
    expect(passesBillingFilters(L({ status: "Delivered", financials: { invoiceStatus: "Sent", dueDate: null } }), preset, NOW)).toBe(false);
    expect(activeBillingFilterCount(preset)).toBe(1);
  });
});

describe("driver facet (incl. Unassigned sentinel)", () => {
  it("matches a selected driver id", () => {
    expect(passesBillingFilters(L({ driverId: "drv_1" }), F({ driverIds: ["drv_1"] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ driverId: "drv_2" }), F({ driverIds: ["drv_1"] }), NOW)).toBe(false);
  });
  it("Unassigned sentinel matches a load with no driver", () => {
    expect(passesBillingFilters(L({ driverId: null }), F({ driverIds: [UNASSIGNED_DRIVER] }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ driverId: "drv_1" }), F({ driverIds: [UNASSIGNED_DRIVER] }), NOW)).toBe(false);
  });
  it("OR within the facet — either driver passes", () => {
    expect(passesBillingFilters(L({ driverId: "drv_2" }), F({ driverIds: ["drv_1", "drv_2"] }), NOW)).toBe(true);
  });
});

describe("due-date window facet (via dayNumberUTC)", () => {
  it("overdue: due before today AND not Paid", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Sent", dueDate: "2026-06-10" } }), F({ dueDateWindow: { kind: "overdue" } }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Paid", dueDate: "2026-06-10" } }), F({ dueDateWindow: { kind: "overdue" } }), NOW)).toBe(false);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Sent", dueDate: "2026-06-20" } }), F({ dueDateWindow: { kind: "overdue" } }), NOW)).toBe(false); // future
  });
  it("thisWeek: Mon Jun 15 .. Sun Jun 21 inclusive", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-15" } }), F({ dueDateWindow: { kind: "thisWeek" } }), NOW)).toBe(true); // Mon
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-21" } }), F({ dueDateWindow: { kind: "thisWeek" } }), NOW)).toBe(true); // Sun
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-22" } }), F({ dueDateWindow: { kind: "thisWeek" } }), NOW)).toBe(false); // next Mon
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-14" } }), F({ dueDateWindow: { kind: "thisWeek" } }), NOW)).toBe(false); // prev Sun
  });
  it("thisMonth: Jun 1 .. Jun 30 inclusive", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-01" } }), F({ dueDateWindow: { kind: "thisMonth" } }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-30" } }), F({ dueDateWindow: { kind: "thisMonth" } }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-07-01" } }), F({ dueDateWindow: { kind: "thisMonth" } }), NOW)).toBe(false);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-05-31" } }), F({ dueDateWindow: { kind: "thisMonth" } }), NOW)).toBe(false);
  });
  it("an EMPTY custom range (no bounds) is a no-op — never hides null-dueDate loads", () => {
    const empty = F({ dueDateWindow: { kind: "custom", from: null, to: null } });
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: null } }), empty, NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-15" } }), empty, NOW)).toBe(true);
    expect(hasActiveBillingFilters(empty)).toBe(false);
    expect(activeBillingFilterCount(empty)).toBe(0);
  });
  it("custom range is inclusive; open ends allowed", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-18" } }), F({ dueDateWindow: { kind: "custom", from: "2026-06-16", to: "2026-06-20" } }), NOW)).toBe(true);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-21" } }), F({ dueDateWindow: { kind: "custom", from: "2026-06-16", to: "2026-06-20" } }), NOW)).toBe(false);
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "2026-06-30" } }), F({ dueDateWindow: { kind: "custom", from: "2026-06-16", to: null } }), NOW)).toBe(true); // open end
  });
  it("a null dueDate is EXCLUDED by any active (non-empty) window", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: null } }), F({ dueDateWindow: { kind: "thisWeek" } }), NOW)).toBe(false);
    expect(passesBillingFilters(L({ financials: null }), F({ dueDateWindow: { kind: "overdue" } }), NOW)).toBe(false);
  });
  it("an unparseable dueDate string is EXCLUDED, not a crash", () => {
    expect(passesBillingFilters(L({ financials: { invoiceStatus: "Pending", dueDate: "not-a-date" } }), F({ dueDateWindow: { kind: "thisWeek" } }), NOW)).toBe(false);
  });
});

describe("facets AND together", () => {
  it("must pass status AND broker AND driver AND due-date", () => {
    const load = L({ driverId: "drv_1", customerName: "RXO", financials: { invoiceStatus: "Overdue", dueDate: "2026-06-10" } });
    const all = F({ invoiceStatuses: ["Overdue"], brokers: ["RXO"], driverIds: ["drv_1"], dueDateWindow: { kind: "overdue" } });
    expect(passesBillingFilters(load, all, NOW)).toBe(true);
    // break one facet → fails
    expect(passesBillingFilters({ ...load, customerName: "TQL" }, all, NOW)).toBe(false);
  });

  it("must ALSO pass the week facet when active", () => {
    const week = weekStartDayNumber({ createdAt: "2026-06-15T12:00:00.000Z" });
    const otherWeek = weekStartDayNumber({ createdAt: "2026-06-24T00:00:00.000Z" });
    const load = L({ driverId: "drv_1", customerName: "RXO", createdAt: "2026-06-15T12:00:00.000Z" });
    expect(passesBillingFilters(load, F({ brokers: ["RXO"], weeks: [week] }), NOW)).toBe(true);
    expect(passesBillingFilters(load, F({ brokers: ["RXO"], weeks: [otherWeek] }), NOW)).toBe(false);
  });
});

describe("option lists + active count", () => {
  it("billingBrokerOptions: distinct, sorted, trimmed", () => {
    expect(billingBrokerOptions([L({ customerName: "TQL" }), L({ customerName: "RXO" }), L({ customerName: "RXO" }), L({ customerName: "  " })]))
      .toEqual(["RXO", "TQL"]);
  });
  it("billingBrokerOptions: unions the Customer directory with load names", () => {
    expect(billingBrokerOptions(
      [L({ customerName: "RXO" }), L({ customerName: "Legacy" })],
      ["Acme", "RXO"]
    )).toEqual(["Acme", "Legacy", "RXO"]);
  });
  it("activeBillingFilterCount counts facets, not values", () => {
    expect(activeBillingFilterCount(F({ invoiceStatuses: ["Paid", "Sent"], brokers: ["RXO"] }))).toBe(2);
    expect(activeBillingFilterCount(F({ dueDateWindow: { kind: "overdue" } }))).toBe(1);
    expect(activeBillingFilterCount(F({ weeks: [12345] }))).toBe(1);
    expect(activeBillingFilterCount(EMPTY_BILLING_FILTERS)).toBe(0);
  });
});

describe("parseBillingFilters — untrusted URL param → filters or null", () => {
  it("round-trips a real filter object", () => {
    const f = F({ invoiceStatuses: ["Paid"], brokers: ["RXO"], driverIds: ["drv_1", UNASSIGNED_DRIVER], dueDateWindow: { kind: "custom", from: "2026-06-01", to: null }, weeks: [19890, 19897] });
    expect(parseBillingFilters(JSON.stringify(f))).toEqual(f);
  });
  it("fills missing facets with defaults (partial JSON stays usable)", () => {
    expect(parseBillingFilters('{"brokers":["TQL"]}')).toEqual(F({ brokers: ["TQL"] }));
  });
  it("parses the delivered-not-billed preset only from a boolean true", () => {
    expect(parseBillingFilters('{"deliveredNotBilled":true}')).toEqual(F({ deliveredNotBilled: true }));
    expect(parseBillingFilters('{"deliveredNotBilled":"true"}')).toEqual(EMPTY_BILLING_FILTERS);
  });
  it("rejects garbage: bad JSON, wrong shapes, unknown enum values", () => {
    expect(parseBillingFilters("not json")).toBeNull();
    expect(parseBillingFilters('"a string"')).toBeNull();
    expect(parseBillingFilters('{"invoiceStatuses":"Paid"}')).toBeNull(); // not an array
    expect(parseBillingFilters('{"brokers":[1,2]}')).toBeNull(); // non-string members
    expect(parseBillingFilters('{"dueDateWindow":{"kind":"nextYear"}}')).toBeNull(); // unknown kind
    expect(parseBillingFilters('{"weeks":["19890"]}')).toBeNull(); // non-number members
    expect(parseBillingFilters('{"weeks":"19890"}')).toBeNull(); // not an array
  });
});
