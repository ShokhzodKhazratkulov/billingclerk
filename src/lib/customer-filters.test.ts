/**
 * P-BILLING.filters customer-filters — the pure aging-bucket predicate for the
 * Customers/AR tab, mirroring dispatch-filters.test.ts's coverage shape.
 */
import { describe, it, expect } from "vitest";
import {
  passesCustomerFilters,
  applyCustomerFilters,
  hasActiveCustomerFilters,
  parseCustomerFilters,
  agingBucketsCodec,
  EMPTY_CUSTOMER_FILTERS,
  AGING_BUCKET_OPTIONS,
  type CustomerFilters,
  type FilterableCustomerAR,
} from "./customer-filters";

const C = (o: Partial<FilterableCustomerAR["aging"]>): FilterableCustomerAR => ({
  aging: { current: 0, d31_60: 0, d61_90: 0, d90plus: 0, ...o },
});
const F = (o: Partial<CustomerFilters>): CustomerFilters => ({ ...EMPTY_CUSTOMER_FILTERS, ...o });

describe("empty filters pass everything", () => {
  it("no active filters → every broker passes", () => {
    expect(passesCustomerFilters(C({}), EMPTY_CUSTOMER_FILTERS)).toBe(true);
    expect(hasActiveCustomerFilters(EMPTY_CUSTOMER_FILTERS)).toBe(false);
    expect(applyCustomerFilters([C({}), C({ current: 100 })], EMPTY_CUSTOMER_FILTERS).length).toBe(2);
  });
});

describe("aging bucket facet", () => {
  it("matches a broker with a nonzero balance in the selected bucket", () => {
    expect(passesCustomerFilters(C({ current: 5000 }), F({ agingBuckets: ["current"] }))).toBe(true);
    expect(passesCustomerFilters(C({ current: 0 }), F({ agingBuckets: ["current"] }))).toBe(false);
  });
  it("a broker with a ZERO balance in every bucket never matches an active filter", () => {
    expect(passesCustomerFilters(C({}), F({ agingBuckets: ["current", "d31_60", "d61_90", "d90plus"] }))).toBe(false);
  });
  it("OR within the facet — any selected bucket with money passes", () => {
    expect(passesCustomerFilters(C({ d90plus: 1 }), F({ agingBuckets: ["current", "d90plus"] }))).toBe(true);
  });
  it("a broker straddling multiple buckets matches on the one selected", () => {
    const c = C({ current: 100, d61_90: 200 });
    expect(passesCustomerFilters(c, F({ agingBuckets: ["d61_90"] }))).toBe(true);
    expect(passesCustomerFilters(c, F({ agingBuckets: ["d31_60"] }))).toBe(false);
  });
  it("exposes the 4 bucket options mirroring BrokerAging field names", () => {
    expect(AGING_BUCKET_OPTIONS.map((o) => o.value)).toEqual(["current", "d31_60", "d61_90", "d90plus"]);
  });
});

describe("applyCustomerFilters", () => {
  it("narrows the list to brokers matching the selected buckets", () => {
    const rows = [C({ current: 100 }), C({ d90plus: 50 }), C({})];
    expect(applyCustomerFilters(rows, F({ agingBuckets: ["d90plus"] }))).toEqual([rows[1]]);
  });
});

describe("agingBucketsCodec — ?caging= comma-list URL param", () => {
  it("encodes a selection as a comma-joined string; empty → null (param omitted)", () => {
    expect(agingBucketsCodec.encode(["d31_60", "d90plus"])).toBe("d31_60,d90plus");
    expect(agingBucketsCodec.encode([])).toBeNull();
  });
  it("decodes a comma list back into the bucket array", () => {
    expect(agingBucketsCodec.decode("current,d61_90")).toEqual(["current", "d61_90"]);
  });
  it("de-dupes a hand-edited URL with a repeated bucket", () => {
    expect(agingBucketsCodec.decode("current,current,d90plus")).toEqual(["current", "d90plus"]);
  });
  it("rejects an unknown bucket token; empty string decodes to null", () => {
    expect(agingBucketsCodec.decode("notabucket")).toBeNull();
    expect(agingBucketsCodec.decode("")).toBeNull();
  });
});

describe("parseCustomerFilters — untrusted URL param → filters or null", () => {
  it("round-trips a real filter object", () => {
    const f = F({ agingBuckets: ["d31_60", "d90plus"] });
    expect(parseCustomerFilters(JSON.stringify(f))).toEqual(f);
  });
  it("defaults a missing agingBuckets key to empty (partial JSON stays usable)", () => {
    expect(parseCustomerFilters("{}")).toEqual(EMPTY_CUSTOMER_FILTERS);
  });
  it("rejects garbage: bad JSON, wrong shapes, unknown bucket values", () => {
    expect(parseCustomerFilters("not json")).toBeNull();
    expect(parseCustomerFilters('"a string"')).toBeNull();
    expect(parseCustomerFilters('{"agingBuckets":"current"}')).toBeNull(); // not an array
    expect(parseCustomerFilters('{"agingBuckets":[1,2]}')).toBeNull(); // non-string members
    expect(parseCustomerFilters('{"agingBuckets":["notabucket"]}')).toBeNull(); // unknown bucket
  });
});
