/**
 * P-BILLING.filters settlement-filters — the pure predicate for the Settlements
 * history table (search + Status facet), mirroring dispatch-filters.test.ts's
 * coverage shape.
 */
import { describe, it, expect } from "vitest";
import {
  passesSettlementFilters,
  applySettlementFilters,
  hasActiveSettlementFilters,
  settlementStatusesCodec,
  EMPTY_SETTLEMENT_FILTERS,
  SETTLEMENT_STATUS_OPTIONS,
  type SettlementHistoryFilters,
  type FilterableStatement,
} from "./settlement-filters";

const S = (o: Partial<FilterableStatement>): FilterableStatement => ({
  driver: { name: "Test Driver" },
  status: "Draft",
  ...o,
});
const F = (o: Partial<SettlementHistoryFilters>): SettlementHistoryFilters => ({ ...EMPTY_SETTLEMENT_FILTERS, ...o });

describe("empty filters pass everything", () => {
  it("no active filters → every statement passes", () => {
    expect(passesSettlementFilters(S({}), EMPTY_SETTLEMENT_FILTERS)).toBe(true);
    expect(hasActiveSettlementFilters(EMPTY_SETTLEMENT_FILTERS)).toBe(false);
    expect(applySettlementFilters([S({}), S({ status: "Paid" })], EMPTY_SETTLEMENT_FILTERS).length).toBe(2);
  });
});

describe("text search facet", () => {
  it("matches driver name case-insensitively", () => {
    expect(passesSettlementFilters(S({ driver: { name: "Test Driver" } }), F({ query: "test" }))).toBe(true);
    expect(passesSettlementFilters(S({ driver: { name: "Owner Op" } }), F({ query: "test" }))).toBe(false);
  });
  it("matches status text too (mirrors the old showSearch behavior)", () => {
    expect(passesSettlementFilters(S({ status: "Finalized" }), F({ query: "final" }))).toBe(true);
  });
  it("matches immutable id and statement number for recorded-activity source links", () => {
    expect(passesSettlementFilters(S({ id: "settlement-abc", statementNumber: 42 }), F({ query: "ment-abc" }))).toBe(true);
    expect(passesSettlementFilters(S({ id: "settlement-abc", statementNumber: 42 }), F({ query: "42" }))).toBe(true);
  });
  it("a null driver doesn't crash the match (treated as empty name)", () => {
    expect(passesSettlementFilters(S({ driver: null }), F({ query: "test" }))).toBe(false);
    expect(passesSettlementFilters(S({ driver: null }), F({ query: "" }))).toBe(true);
  });
  it("a null/unset status defaults to Draft for matching (mirrors the Status column's own fallback)", () => {
    expect(passesSettlementFilters(S({ status: null }), F({ query: "draft" }))).toBe(true);
  });
});

describe("status facet", () => {
  it("matches a selected status", () => {
    expect(passesSettlementFilters(S({ status: "Paid" }), F({ statuses: ["Paid"] }))).toBe(true);
    expect(passesSettlementFilters(S({ status: "Draft" }), F({ statuses: ["Paid"] }))).toBe(false);
  });
  it("OR within the facet", () => {
    expect(passesSettlementFilters(S({ status: "Voided" }), F({ statuses: ["Paid", "Voided"] }))).toBe(true);
  });
  it("a null/unset status defaults to Draft for the facet too", () => {
    expect(passesSettlementFilters(S({ status: null }), F({ statuses: ["Draft"] }))).toBe(true);
    expect(passesSettlementFilters(S({ status: undefined }), F({ statuses: ["Paid"] }))).toBe(false);
  });
  it("exposes the 4 real lifecycle values", () => {
    expect(SETTLEMENT_STATUS_OPTIONS).toEqual(["Draft", "Finalized", "Paid", "Voided"]);
  });
});

describe("facets AND together", () => {
  it("must match the query AND be a selected status", () => {
    const s = S({ driver: { name: "Test Driver" }, status: "Paid" });
    expect(passesSettlementFilters(s, F({ query: "test", statuses: ["Paid"] }))).toBe(true);
    expect(passesSettlementFilters(s, F({ query: "test", statuses: ["Draft"] }))).toBe(false);
    expect(passesSettlementFilters(s, F({ query: "owner", statuses: ["Paid"] }))).toBe(false);
  });
});

describe("settlementStatusesCodec — ?hstatus= comma-list URL param", () => {
  it("encodes/decodes round-trip; empty encodes to null", () => {
    expect(settlementStatusesCodec.encode(["Finalized", "Paid"])).toBe("Finalized,Paid");
    expect(settlementStatusesCodec.encode([])).toBeNull();
    expect(settlementStatusesCodec.decode("Finalized,Paid")).toEqual(["Finalized", "Paid"]);
  });
  it("rejects an unknown status token; empty string decodes to null", () => {
    expect(settlementStatusesCodec.decode("NotAStatus")).toBeNull();
    expect(settlementStatusesCodec.decode("")).toBeNull();
  });
  it("de-dupes a hand-edited URL with a repeated status", () => {
    expect(settlementStatusesCodec.decode("Paid,Paid,Draft")).toEqual(["Paid", "Draft"]);
  });
});
