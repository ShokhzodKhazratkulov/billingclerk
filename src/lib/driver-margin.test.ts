import { describe, it, expect } from "vitest";
import { DEFAULT_COMPANY_KEEP, defaultCompanyKeep, normalizeCompanyKeep } from "./driver-margin";
import { settle } from "./money";

describe("driver-type margin defaults (company-keep %)", () => {
  it("company driver keeps the larger share (company 70 / driver 30)", () => {
    const keep = defaultCompanyKeep("Company Driver");
    expect(keep).toBe(70);
    const s = settle(100_000, keep);
    expect(s.netProfit).toBe(70_000); // company
    expect(s.driverPay).toBe(30_000); // driver
  });
  it("owner operator gets the larger share (company 10 / driver 90)", () => {
    const keep = defaultCompanyKeep("Owner Operator");
    expect(keep).toBe(10);
    const s = settle(100_000, keep);
    expect(s.netProfit).toBe(10_000); // company dispatch cut
    expect(s.driverPay).toBe(90_000); // driver keeps most
  });
  it("lease driver sits in between (company 40 / driver 60)", () => {
    expect(defaultCompanyKeep("Lease Driver")).toBe(40);
  });
  it("unknown type falls back to 70", () => {
    expect(defaultCompanyKeep("Something Else")).toBe(70);
    expect(defaultCompanyKeep(null)).toBe(70);
    expect(defaultCompanyKeep(undefined)).toBe(70);
  });
  it("the constant map matches the helper", () => {
    expect(DEFAULT_COMPANY_KEEP["Company Driver"]).toBe(70);
    expect(DEFAULT_COMPANY_KEEP["Owner Operator"]).toBe(10);
  });
});

describe("normalizeCompanyKeep (OrgConfig override validation, audit #41)", () => {
  it("accepts a finite in-range override, including decimals", () => {
    expect(normalizeCompanyKeep("30")).toBe(30);
    expect(normalizeCompanyKeep("70.5")).toBe(70.5);
    expect(normalizeCompanyKeep("100")).toBe(100);
    expect(normalizeCompanyKeep("0.5")).toBe(0.5);
  });
  it("treats 0 as NOT CONFIGURED (falls back to 70) — must never silently zero driver pay", () => {
    const keep = normalizeCompanyKeep("0");
    expect(keep).toBe(70);
    // proves the guarded failure mode: with keep=0, settle() books driverPay 0
    expect(settle(100_000, 0).driverPay).toBe(0);
    expect(settle(100_000, keep).driverPay).toBe(30_000);
  });
  it("falls back on out-of-range values that would make settle() throw on every ingest", () => {
    expect(normalizeCompanyKeep("-5")).toBe(70);
    expect(normalizeCompanyKeep("150")).toBe(70);
    expect(() => settle(100_000, -5)).toThrow(); // the failure mode being guarded
  });
  it("falls back on garbage/unset", () => {
    expect(normalizeCompanyKeep("abc")).toBe(70);
    expect(normalizeCompanyKeep("")).toBe(70);
    expect(normalizeCompanyKeep(null)).toBe(70);
    expect(normalizeCompanyKeep(undefined)).toBe(70);
  });
});
