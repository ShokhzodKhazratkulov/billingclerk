import { describe, expect, it } from "vitest";
import {
  settlementDateCodec,
  settlementEligibilityPeriod,
  settlementPeriodDefaults,
} from "./settlement-date-codec";

describe("settlementDateCodec", () => {
  it("rejects impossible settlement period URL days", () => {
    expect(settlementDateCodec.decode("2026-02-30")).toBeNull();
    expect(settlementDateCodec.decode("2026-02-29")).toBeNull();
    expect(settlementDateCodec.decode("2026-13-01")).toBeNull();
  });

  it("accepts a real leap-day settlement period URL day", () => {
    expect(settlementDateCodec.decode("2028-02-29")).toBe("2028-02-29");
  });
});

describe("settlementPeriodDefaults", () => {
  it("uses the New York business day during the UTC-next-day evening window", () => {
    expect(settlementPeriodDefaults(new Date("2026-08-13T02:30:00.000Z"))).toEqual({
      periodStart: "2026-08-06",
      periodEnd: "2026-08-12",
    });
  });

  it("subtracts seven calendar days across spring DST instead of 168 elapsed hours", () => {
    // Mar 15 00:30 EDT. Subtracting 168 hours lands at Mar 7 23:30 EST, but the
    // business-calendar seven-day period starts on the named day Mar 9.
    expect(settlementPeriodDefaults(new Date("2026-03-15T04:30:00.000Z"))).toEqual({
      periodStart: "2026-03-09",
      periodEnd: "2026-03-15",
    });
  });

  it("subtracts seven calendar days across fall DST", () => {
    expect(settlementPeriodDefaults(new Date("2026-11-08T05:30:00.000Z"))).toEqual({
      periodStart: "2026-11-02",
      periodEnd: "2026-11-08",
    });
  });

  it("produces disjoint consecutive seven-day windows across spring DST", () => {
    const previous = settlementPeriodDefaults(new Date("2026-03-08T16:00:00.000Z"));
    const current = settlementPeriodDefaults(new Date("2026-03-15T16:00:00.000Z"));
    expect(previous).toEqual({ periodStart: "2026-03-02", periodEnd: "2026-03-08" });
    expect(current).toEqual({ periodStart: "2026-03-09", periodEnd: "2026-03-15" });
    expect(previous.periodEnd < current.periodStart).toBe(true);
  });

  it("produces disjoint consecutive seven-day windows across fall DST", () => {
    const previous = settlementPeriodDefaults(new Date("2026-11-01T17:00:00.000Z"));
    const current = settlementPeriodDefaults(new Date("2026-11-08T17:00:00.000Z"));
    expect(previous).toEqual({ periodStart: "2026-10-26", periodEnd: "2026-11-01" });
    expect(current).toEqual({ periodStart: "2026-11-02", periodEnd: "2026-11-08" });
    expect(previous.periodEnd < current.periodStart).toBe(true);
  });
});

describe("settlementEligibilityPeriod", () => {
  it("includes the UTC-next-day evening that still belongs to the New York end day", () => {
    const period = settlementEligibilityPeriod("2026-08-17", "2026-08-23")!;
    expect(period.start.toISOString()).toBe("2026-08-17T04:00:00.000Z");
    expect(period.end.toISOString()).toBe("2026-08-24T03:59:59.999Z");
    expect(new Date("2026-08-24T02:38:35.000Z").getTime()).toBeLessThanOrEqual(period.end.getTime());
  });

  it("resolves each DST boundary independently", () => {
    expect(settlementEligibilityPeriod("2026-03-08", "2026-03-08")).toEqual({
      start: new Date("2026-03-08T05:00:00.000Z"),
      end: new Date("2026-03-09T03:59:59.999Z"),
    });
    expect(settlementEligibilityPeriod("2026-11-01", "2026-11-01")).toEqual({
      start: new Date("2026-11-01T04:00:00.000Z"),
      end: new Date("2026-11-02T04:59:59.999Z"),
    });
  });

  it("fails closed for invalid dates, inverted ranges, and unknown zones", () => {
    expect(settlementEligibilityPeriod("2026-02-30", "2026-03-01")).toBeNull();
    expect(settlementEligibilityPeriod("2026-08-24", "2026-08-23")).toBeNull();
    expect(settlementEligibilityPeriod("2026-08-23", "2026-08-23", "Not/AZone")).toBeNull();
  });
});
