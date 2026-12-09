/**
 * P-DISPATCH.4 dispatch-filters — the pure filter predicate. All facets AND together,
 * values within a facet OR. Date windows go through dayNumberUTC (shared day math).
 */
import { describe, it, expect } from "vitest";
import {
  passesDispatchFilters,
  applyDispatchFilters,
  stateOf,
  brokerOptions,
  stateOptions,
  hasActiveFilters,
  activeFilterCount,
  parseDispatchFilters,
  needsReviewDispatchHref,
  EMPTY_FILTERS,
  UNASSIGNED_DRIVER,
  type DispatchFilters,
  type FilterableLoad,
} from "./dispatch-filters";

// A fixed "now": 2026-06-15 is a Monday (UTC) — makes week math deterministic.
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0); // Mon Jun 15 2026

const L = (o: Partial<FilterableLoad>): FilterableLoad => ({
  customerName: "RXO", origin: "Dallas, TX", destination: "Atlanta, GA",
  pickupDate: "2026-06-15", deliveryDate: "2026-06-17", driverId: "drv_1", status: "Pending",
  ...o,
});
const F = (o: Partial<DispatchFilters>): DispatchFilters => ({ ...EMPTY_FILTERS, ...o });

describe("stateOf", () => {
  it("pulls the 2-letter state after the last comma", () => {
    expect(stateOf("Dallas, TX")).toBe("TX");
    expect(stateOf("Los Angeles, CA 90001")).toBe("CA"); // drops trailing ZIP
    expect(stateOf("Newark, NJ")).toBe("NJ");
  });
  it("null on unparseable / missing", () => {
    expect(stateOf(null)).toBeNull();
    expect(stateOf("Somewhere")).toBeNull();      // no comma, not a 2-letter token
    expect(stateOf("City, Texas")).toBeNull();    // full word, not 2-letter code
    expect(stateOf("")).toBeNull();
  });
  it("tolerates a trailing country segment (City, ST, Country)", () => {
    expect(stateOf("El Paso, TX, USA")).toBe("TX");
    expect(stateOf("Houston, TX, United States")).toBe("TX");
    expect(stateOf("Dallas, TX, US")).toBe("TX");       // skips the country code US
    expect(stateOf("Toronto, ON, CA")).toBe("ON");      // CA here is the country
  });
  it("a bare two-letter final segment still reads as the state", () => {
    expect(stateOf("Sacramento, CA")).toBe("CA");       // California, no country suffix
    expect(stateOf("Newark, NJ 07102")).toBe("NJ");
  });
});

describe("empty filters pass everything", () => {
  it("no active filters → every load passes", () => {
    expect(passesDispatchFilters(L({}), EMPTY_FILTERS, NOW)).toBe(true);
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
    expect(applyDispatchFilters([L({}), L({ driverId: null })], EMPTY_FILTERS, NOW).length).toBe(2);
  });
});

describe("driver facet (incl. Unassigned sentinel)", () => {
  it("matches a selected driver id", () => {
    expect(passesDispatchFilters(L({ driverId: "drv_1" }), F({ driverIds: ["drv_1"] }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ driverId: "drv_2" }), F({ driverIds: ["drv_1"] }), NOW)).toBe(false);
  });
  it("Unassigned sentinel matches a load with no driver", () => {
    expect(passesDispatchFilters(L({ driverId: null }), F({ driverIds: [UNASSIGNED_DRIVER] }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ driverId: "drv_1" }), F({ driverIds: [UNASSIGNED_DRIVER] }), NOW)).toBe(false);
  });
  it("OR within the facet — either driver passes", () => {
    expect(passesDispatchFilters(L({ driverId: "drv_2" }), F({ driverIds: ["drv_1", "drv_2"] }), NOW)).toBe(true);
  });
});

describe("broker facet", () => {
  it("exact customerName match", () => {
    expect(passesDispatchFilters(L({ customerName: "RXO" }), F({ brokers: ["RXO"] }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ customerName: "TQL" }), F({ brokers: ["RXO"] }), NOW)).toBe(false);
  });
});

describe("needs-review queue", () => {
  it("includes only explicitly flagged loads and composes with other facets", () => {
    const review = F({ needsReviewOnly: true, brokers: ["RXO"] });
    expect(passesDispatchFilters(L({ needsReview: true, customerName: "RXO" }), review, NOW)).toBe(true);
    expect(passesDispatchFilters(L({ needsReview: false, customerName: "RXO" }), review, NOW)).toBe(false);
    expect(passesDispatchFilters(L({ needsReview: true, customerName: "TQL" }), review, NOW)).toBe(false);
    expect(activeFilterCount(review)).toBe(2);
  });
});

describe("lane (state) facet — origin OR destination", () => {
  it("matches when ORIGIN state is selected", () => {
    expect(passesDispatchFilters(L({ origin: "Dallas, TX", destination: "Atlanta, GA" }), F({ states: ["TX"] }), NOW)).toBe(true);
  });
  it("matches when DESTINATION state is selected (a load TO Texas is a TX load)", () => {
    expect(passesDispatchFilters(L({ origin: "Newark, NJ", destination: "Houston, TX" }), F({ states: ["TX"] }), NOW)).toBe(true);
  });
  it("no match when neither end is in the set", () => {
    expect(passesDispatchFilters(L({ origin: "Newark, NJ", destination: "Atlanta, GA" }), F({ states: ["TX"] }), NOW)).toBe(false);
  });
  it("a load with no parseable state is never wrongly included", () => {
    expect(passesDispatchFilters(L({ origin: "Somewhere", destination: "Elsewhere" }), F({ states: ["TX"] }), NOW)).toBe(false);
  });
});

describe("date window facet (via dayNumberUTC)", () => {
  it("today: only the load whose pickup is today", () => {
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-15" }), F({ dateWindow: { kind: "today" } }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-16" }), F({ dateWindow: { kind: "today" } }), NOW)).toBe(false);
  });
  it("thisWeek: Mon Jun 15 .. Sun Jun 21 inclusive", () => {
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-15" }), F({ dateWindow: { kind: "thisWeek" } }), NOW)).toBe(true); // Mon
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-21" }), F({ dateWindow: { kind: "thisWeek" } }), NOW)).toBe(true); // Sun
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-22" }), F({ dateWindow: { kind: "thisWeek" } }), NOW)).toBe(false); // next Mon
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-14" }), F({ dateWindow: { kind: "thisWeek" } }), NOW)).toBe(false); // prev Sun
  });
  it("next7: today .. +6", () => {
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-21" }), F({ dateWindow: { kind: "next7" } }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-22" }), F({ dateWindow: { kind: "next7" } }), NOW)).toBe(false);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-14" }), F({ dateWindow: { kind: "next7" } }), NOW)).toBe(false); // past
  });
  it("overdue: pickup before today AND not delivered/cancelled", () => {
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-10", status: "Pending" }), F({ dateWindow: { kind: "overdue" } }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-10", status: "Delivered" }), F({ dateWindow: { kind: "overdue" } }), NOW)).toBe(false);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-20", status: "Pending" }), F({ dateWindow: { kind: "overdue" } }), NOW)).toBe(false); // future
  });
  it("an EMPTY custom range (no bounds) is a no-op — never hides dateless loads", () => {
    const empty = F({ dateWindow: { kind: "custom", from: null, to: null } });
    expect(passesDispatchFilters(L({ pickupDate: null }), empty, NOW)).toBe(true);   // dateless still shown
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-15" }), empty, NOW)).toBe(true);
    expect(hasActiveFilters(empty)).toBe(false);  // doesn't light the Clear/pill affordance
    expect(activeFilterCount(empty)).toBe(0);
  });
  it("custom range is inclusive; open ends allowed", () => {
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-18" }), F({ dateWindow: { kind: "custom", from: "2026-06-16", to: "2026-06-20" } }), NOW)).toBe(true);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-21" }), F({ dateWindow: { kind: "custom", from: "2026-06-16", to: "2026-06-20" } }), NOW)).toBe(false);
    expect(passesDispatchFilters(L({ pickupDate: "2026-06-30" }), F({ dateWindow: { kind: "custom", from: "2026-06-16", to: null } }), NOW)).toBe(true); // open end
  });
  it("dateField switches which column the window reads", () => {
    const load = L({ pickupDate: "2026-06-10", deliveryDate: "2026-06-15" });
    expect(passesDispatchFilters(load, F({ dateField: "pickupDate", dateWindow: { kind: "today" } }), NOW)).toBe(false); // pickup ≠ today
    expect(passesDispatchFilters(load, F({ dateField: "deliveryDate", dateWindow: { kind: "today" } }), NOW)).toBe(true);  // delivery = today
  });
  it("a load missing the chosen date is excluded by any active window", () => {
    expect(passesDispatchFilters(L({ pickupDate: null }), F({ dateWindow: { kind: "today" } }), NOW)).toBe(false);
  });
});

describe("facets AND together", () => {
  it("must pass driver AND broker AND state AND date", () => {
    const load = L({ driverId: "drv_1", customerName: "RXO", origin: "Dallas, TX", pickupDate: "2026-06-15" });
    const all = F({ driverIds: ["drv_1"], brokers: ["RXO"], states: ["TX"], dateWindow: { kind: "today" } });
    expect(passesDispatchFilters(load, all, NOW)).toBe(true);
    // break one facet → fails
    expect(passesDispatchFilters({ ...load, customerName: "TQL" }, all, NOW)).toBe(false);
  });
});

describe("option lists + active count", () => {
  it("brokerOptions: distinct, sorted, trimmed", () => {
    expect(brokerOptions([L({ customerName: "TQL" }), L({ customerName: "RXO" }), L({ customerName: "RXO" }), L({ customerName: "  " })]))
      .toEqual(["RXO", "TQL"]);
  });
  it("brokerOptions: unions the Customer directory with load names (zero-load brokers appear)", () => {
    // Directory has a broker with NO load yet ("Acme"); a load names a broker not
    // in the directory yet ("Legacy"). Both surface; dupes collapse; sorted+trimmed.
    expect(brokerOptions(
      [L({ customerName: "RXO" }), L({ customerName: "Legacy" }), L({ customerName: "  " })],
      ["Acme", "RXO", " Bravo "]
    )).toEqual(["Acme", "Bravo", "Legacy", "RXO"]);
  });
  it("stateOptions: distinct origin+destination states, sorted", () => {
    expect(stateOptions([L({ origin: "Dallas, TX", destination: "Atlanta, GA" }), L({ origin: "Newark, NJ", destination: "Houston, TX" })]))
      .toEqual(["GA", "NJ", "TX"]);
  });
  it("activeFilterCount counts facets, not values", () => {
    expect(activeFilterCount(F({ driverIds: ["a", "b"], brokers: ["RXO"] }))).toBe(2);
    expect(activeFilterCount(F({ dateWindow: { kind: "today" } }))).toBe(1);
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
  });
});

describe("parseDispatchFilters — untrusted URL param → filters or null", () => {
  it("deep-links the dashboard queue into table mode with review filtering", () => {
    const url = new URL(needsReviewDispatchHref(), "http://test");
    expect(url.searchParams.get("mode")).toBe("table");
    expect(parseDispatchFilters(url.searchParams.get("f")!)).toEqual(F({ needsReviewOnly: true }));
  });
  it("round-trips a real filter object", () => {
    const f = F({ driverIds: ["drv_1", UNASSIGNED_DRIVER], brokers: ["RXO"], dateField: "deliveryDate", dateWindow: { kind: "custom", from: "2026-06-01", to: null } });
    expect(parseDispatchFilters(JSON.stringify(f))).toEqual(f);
  });
  it("fills missing facets with defaults (partial JSON stays usable)", () => {
    expect(parseDispatchFilters('{"brokers":["TQL"]}')).toEqual(F({ brokers: ["TQL"] }));
  });
  it("parses the needs-review flag without trusting non-boolean values", () => {
    expect(parseDispatchFilters('{"needsReviewOnly":true}')).toEqual(F({ needsReviewOnly: true }));
    expect(parseDispatchFilters('{"needsReviewOnly":"true"}')).toEqual(EMPTY_FILTERS);
  });
  it("rejects garbage: bad JSON, wrong shapes, unknown enum values", () => {
    expect(parseDispatchFilters("not json")).toBeNull();
    expect(parseDispatchFilters('"a string"')).toBeNull();
    expect(parseDispatchFilters('{"driverIds":"drv_1"}')).toBeNull(); // not an array
    expect(parseDispatchFilters('{"brokers":[1,2]}')).toBeNull(); // non-string members
    expect(parseDispatchFilters('{"dateField":"createdAt"}')).toBeNull(); // unknown field
    expect(parseDispatchFilters('{"dateWindow":{"kind":"nextYear"}}')).toBeNull(); // unknown kind
  });
});
