import { describe, it, expect } from "vitest";
import {
  parseMarginPercent,
  companyCutToDriverPay,
  companyCutPercentToDriverShareBps,
  driverPayToCompanyCut,
} from "./margin";

describe("parseMarginPercent", () => {
  it("accepts an in-range integer", () => {
    expect(parseMarginPercent("45")).toBe(45);
  });

  it("accepts an in-range decimal", () => {
    expect(parseMarginPercent("12.5")).toBe(12.5);
  });

  it("accepts the lower bound 0", () => {
    expect(parseMarginPercent("0")).toBe(0);
  });

  it("accepts the upper bound 100", () => {
    expect(parseMarginPercent("100")).toBe(100);
  });

  it("accepts scientific notation that lands in range", () => {
    // Number("1e2") === 100 — a real number in range, so it is valid.
    expect(parseMarginPercent("1e2")).toBe(100);
  });

  it("treats empty string as unset (null)", () => {
    expect(parseMarginPercent("")).toBeNull();
  });

  it("treats whitespace-only as unset (null)", () => {
    expect(parseMarginPercent("  ")).toBeNull();
  });

  it("rejects a trailing-garbage typo that parseFloat would salvage", () => {
    // parseFloat("1o") === 1; Number("1o") === NaN — the strictness is the fix.
    expect(parseMarginPercent("1o")).toBeNull();
  });

  it("rejects non-numeric text", () => {
    expect(parseMarginPercent("abc")).toBeNull();
  });

  it("rejects a negative value", () => {
    expect(parseMarginPercent("-1")).toBeNull();
  });

  it("rejects an above-range value", () => {
    expect(parseMarginPercent("101")).toBeNull();
  });

  it("rejects Infinity", () => {
    expect(parseMarginPercent("Infinity")).toBeNull();
  });
});

describe("companyCutToDriverPay / driverPayToCompanyCut (UI-edge conversion)", () => {
  it("reflects an integer company cut to driver pay", () => {
    expect(companyCutToDriverPay(70)).toBe(30);
    expect(companyCutToDriverPay(10)).toBe(90);
    expect(companyCutToDriverPay(40)).toBe(60);
  });

  it("reflects an integer driver pay back to company cut", () => {
    expect(driverPayToCompanyCut(30)).toBe(70);
    expect(driverPayToCompanyCut(90)).toBe(10);
    expect(driverPayToCompanyCut(60)).toBe(40);
  });

  it("round-trips integers through both directions", () => {
    for (const cut of [0, 1, 10, 45, 55, 70, 99, 100]) {
      expect(driverPayToCompanyCut(companyCutToDriverPay(cut))).toBe(cut);
    }
  });

  it("round-trips 2-decimal values through both directions", () => {
    for (const cut of [12.5, 33.33, 87.9, 0.01, 99.99]) {
      expect(driverPayToCompanyCut(companyCutToDriverPay(cut))).toBeCloseTo(
        cut,
        10
      );
    }
  });

  it("handles the 0/100 edges", () => {
    expect(companyCutToDriverPay(0)).toBe(100);
    expect(companyCutToDriverPay(100)).toBe(0);
    expect(driverPayToCompanyCut(0)).toBe(100);
    expect(driverPayToCompanyCut(100)).toBe(0);
  });

  it("kills float noise from a typed 2-decimal value (12.099999999999994 case)", () => {
    // 100 - 87.9 in raw JS float math is 12.099999999999994; the helper must
    // round to the clean 2-decimal value a user actually typed.
    expect(companyCutToDriverPay(87.9)).toBe(12.1);
    expect(driverPayToCompanyCut(87.9)).toBe(12.1);
  });
});

describe("companyCutPercentToDriverShareBps", () => {
  it("makes the opposite polarity explicit and returns integer basis points", () => {
    expect(companyCutPercentToDriverShareBps(40)).toBe(6_000);
    expect(companyCutPercentToDriverShareBps(12.5)).toBe(8_750);
    expect(companyCutPercentToDriverShareBps(87.9)).toBe(1_210);
  });

  it("preserves both boundary values", () => {
    expect(companyCutPercentToDriverShareBps(0)).toBe(10_000);
    expect(companyCutPercentToDriverShareBps(100)).toBe(0);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.01, 100.01])(
    "rejects an invalid company cut (%s)",
    (cut) => {
      expect(() => companyCutPercentToDriverShareBps(cut)).toThrow(RangeError);
    }
  );
});
