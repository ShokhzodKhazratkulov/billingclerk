import { describe, it, expect } from "vitest";
import {
  MoneyError,
  confirmAllocationCents,
  contributionCents,
  formatUSD,
  invoiceFaceValueCents,
  normalizeDollarInput,
  openBalanceCents,
  roundCents,
  roundSignedCents,
  settle,
  settleCarryForward,
  settleManual,
  splitCents,
  toCents,
  toCentsStrict,
  toCSVDecimal,
  toDollars,
} from "./money";

describe("normalizeDollarInput", () => {
  it("normalizes only complete, conventionally grouped dollar inputs", () => {
    expect(normalizeDollarInput("$ 1,250.50")).toBe("1250.50");
    expect(normalizeDollarInput(".50")).toBe("0.50");
    expect(normalizeDollarInput("1200 USD / 2 cars")).toBeNull();
    expect(normalizeDollarInput("12-15-2026")).toBeNull();
    expect(normalizeDollarInput("1200garbage")).toBeNull();
    expect(normalizeDollarInput("1,2,3")).toBeNull();
  });
});

describe("openBalanceCents", () => {
  it("subtracts a measured payment from the invoice gross, in integer cents", () => {
    expect(openBalanceCents(1_250_00, 200_00)).toBe(1_050_00);
    // A FULLY paid invoice has a MEASURED zero open balance. That is a real
    // fact and must stay 0 — it is only the UNKNOWN case that may never be 0.
    expect(openBalanceCents(1_250_00, 1_250_00)).toBe(0);
  });

  it("subtracts an approved write-off without counting it as cash", () => {
    expect(openBalanceCents(1_000_000, 968_800, 31_200)).toBe(0);
    expect(openBalanceCents(1_000_000, 0, 31_200)).toBe(968_800);
  });

  it("does NOT clamp an overpay — a negative open balance is a credit we owe", () => {
    expect(openBalanceCents(100_00, 120_00)).toBe(-20_00);
  });

  it("throws on non-integer cents rather than rounding a float into the ledger", () => {
    expect(() => openBalanceCents(100.5, 0)).toThrow(MoneyError);
    expect(() => openBalanceCents(100, 0.25)).toThrow(MoneyError);
    expect(() => openBalanceCents(100, 0, 0.25)).toThrow(MoneyError);
    expect(() => openBalanceCents(Number.NaN, 0)).toThrow(MoneyError);
  });

  it("throws rather than returning an unsafe integer", () => {
    expect(() => openBalanceCents(Number.MAX_SAFE_INTEGER, -10)).toThrow(MoneyError);
    expect(() => openBalanceCents(0, Number.MAX_SAFE_INTEGER, 1)).toThrow(MoneyError);
  });
});

describe("invoiceFaceValueCents", () => {
  it("adds approved accessorial cents without changing the haul gross", () => {
    const gross = 100_000;
    expect(invoiceFaceValueCents(gross, 25_000)).toBe(125_000);
    expect(gross).toBe(100_000);
  });

  it("refuses negative, fractional, and unsafe cents", () => {
    expect(() => invoiceFaceValueCents(-1, 0)).toThrow(MoneyError);
    expect(() => invoiceFaceValueCents(1, -1)).toThrow(MoneyError);
    expect(() => invoiceFaceValueCents(1.5, 0)).toThrow(MoneyError);
    expect(() => invoiceFaceValueCents(Number.MAX_SAFE_INTEGER, 1)).toThrow(MoneyError);
  });
});

describe("toCents", () => {
  it("converts a number of dollars to integer cents", () => {
    expect(toCents(1000)).toBe(100_000);
    expect(toCents(12.5)).toBe(1250);
  });
  it("parses $-and-comma strings", () => {
    expect(toCents("$1,250.50")).toBe(125_050);
    expect(toCents("1450")).toBe(145_000);
  });
  it("rounds half-up and never produces a fractional cent", () => {
    expect(toCents(0.005)).toBe(1); // 0.5 cent -> 1
    expect(Number.isInteger(toCents(33.335))).toBe(true);
  });
  it("returns 0 for null/undefined/garbage", () => {
    expect(toCents(null)).toBe(0);
    expect(toCents(undefined)).toBe(0);
    expect(toCents("abc")).toBe(0);
  });
});

describe("toCentsStrict (autonomous-ingest money boundary, audit #6)", () => {
  it("treats null/undefined/empty/whitespace as ABSENT -> 0 cents", () => {
    expect(toCentsStrict(null)).toBe(0);
    expect(toCentsStrict(undefined)).toBe(0);
    expect(toCentsStrict("")).toBe(0);
    expect(toCentsStrict("   ")).toBe(0);
  });
  it("parses present, valid values exactly like toCents", () => {
    expect(toCentsStrict(1200)).toBe(120_000);
    expect(toCentsStrict("$1,250.50")).toBe(125_050);
    expect(toCentsStrict("1450")).toBe(145_000);
    expect(toCentsStrict(0.01)).toBe(1);
  });
  it("THROWS MoneyError on present-but-garbage (where toCents silently returns 0)", () => {
    expect(() => toCentsStrict("abc")).toThrow(MoneyError);
    expect(() => toCentsStrict("N/A")).toThrow(MoneyError);
    expect(() => toCentsStrict("$")).toThrow(MoneyError);
    expect(toCents("abc")).toBe(0); // documents the exact silent fallback being guarded
  });
  it("THROWS on prefix-parse garbage that parseFloat would 'rescue' into a wrong amount", () => {
    expect(() => toCentsStrict("12-15-2026")).toThrow(MoneyError); // date -> would book $12.00
    expect(() => toCentsStrict("1200 USD / 2 cars")).toThrow(MoneyError); // -> would book $1200
    expect(() => toCentsStrict("1.2.3")).toThrow(MoneyError);
    expect(() => toCentsStrict("1200-1400")).toThrow(MoneyError); // rate range
  });
  it("still accepts $ / commas / interior whitespace as formatting", () => {
    expect(toCentsStrict("$ 1,250.50")).toBe(125_050);
    expect(toCentsStrict(".50")).toBe(50);
  });
  it("THROWS on a present zero or negative — a $0 rate-con is bad extraction, not a free load", () => {
    expect(() => toCentsStrict(0)).toThrow(MoneyError);
    expect(() => toCentsStrict("0")).toThrow(MoneyError);
    expect(() => toCentsStrict("$0.00")).toThrow(MoneyError);
    expect(() => toCentsStrict(-5)).toThrow(MoneyError);
    expect(() => toCentsStrict("-1200")).toThrow(MoneyError);
  });
});

describe("toDollars", () => {
  it("inverts toCents", () => {
    expect(toDollars(125_050)).toBe(1250.5);
    expect(toDollars(null)).toBe(0);
  });
});

describe("formatUSD", () => {
  it("renders integer cents as a USD string (not 100x)", () => {
    expect(formatUSD(100_000)).toBe("$1,000.00");
    expect(formatUSD(145_000)).toBe("$1,450.00");
    expect(formatUSD(0)).toBe("$0.00");
    expect(formatUSD(null)).toBe("$0.00");
  });
});

// The ONE sanctioned cents→decimal-string conversion used by the CSV export
// paths (billing-view, drill-down-drawer, settlements-section,
// customers-section) — must stay unformatted (no $, no thousands separator)
// so spreadsheets parse the cell as a number.
describe("toCSVDecimal", () => {
  it("converts whole-dollar cents to a 2-decimal string", () => {
    expect(toCSVDecimal(100_000)).toBe("1000.00");
  });
  it("converts sub-dollar cents to a 2-decimal string", () => {
    expect(toCSVDecimal(150)).toBe("1.50");
  });
  it("renders zero as \"0.00\"", () => {
    expect(toCSVDecimal(0)).toBe("0.00");
  });
  // Matches the impl's `?? 0` fallback (same as formatUSD/toDollars) — null/
  // undefined render as "0.00", not an empty cell or "NaN".
  it("renders null as \"0.00\" (the ?? 0 fallback, matching formatUSD/toDollars)", () => {
    expect(toCSVDecimal(null)).toBe("0.00");
  });
  it("renders undefined as \"0.00\" (the ?? 0 fallback, matching formatUSD/toDollars)", () => {
    expect(toCSVDecimal(undefined)).toBe("0.00");
  });
});

describe("settle (company-cut margin)", () => {
  it("keeps marginPercent as the company's net and the driver gets the rest", () => {
    // $1000 @ 30% -> net $300, driver $700 (the decided company-cut model)
    const s = settle(100_000, 30);
    expect(s.grossRate).toBe(100_000);
    expect(s.netProfit).toBe(30_000);
    expect(s.driverPay).toBe(70_000);
  });
  it("reconciles to the cent: gross == driverPay + netProfit", () => {
    for (const [g, m] of [
      [100_000, 30],
      [145_000, 22],
      [99_999, 17],
      [33_333, 33],
    ] as const) {
      const s = settle(g, m);
      expect(s.driverPay + s.netProfit).toBe(s.grossRate);
    }
  });
  it("with no/zero margin the company keeps all, driver 0", () => {
    expect(settle(100_000, 0)).toEqual({ grossRate: 100_000, driverPay: 0, netProfit: 100_000 });
    expect(settle(100_000, null)).toEqual({ grossRate: 100_000, driverPay: 0, netProfit: 100_000 });
  });
});

describe("settleManual (explicit driver pay)", () => {
  it("derives netProfit so the identity holds", () => {
    const s = settleManual(200_000, 150_000);
    expect(s).toEqual({ grossRate: 200_000, driverPay: 150_000, netProfit: 50_000 });
  });
  it("allows driverPay == gross (zero company profit)", () => {
    expect(settleManual(100_000, 100_000)).toEqual({ grossRate: 100_000, driverPay: 100_000, netProfit: 0 });
  });
});

describe("contributionCents (signed trip contribution)", () => {
  it("keeps a profitable run positive and a guaranteed-rate loss negative", () => {
    expect(contributionCents(200_000, 150_000)).toBe(50_000);
    expect(contributionCents(90_000, 120_000)).toBe(-30_000);
  });

  it("refuses fractional, negative and unsafe input rather than coercing it", () => {
    expect(() => contributionCents(100.5, 50)).toThrow(MoneyError);
    expect(() => contributionCents(-1, 0)).toThrow(MoneyError);
    expect(() => contributionCents(100, -1)).toThrow(MoneyError);
    expect(() => contributionCents(Number.MAX_SAFE_INTEGER + 1, 0)).toThrow(MoneyError);
  });
});

// P0 hardening — the ledger must never hold impossible money. settle() and
// settleManual() throw MoneyError; callers turn it into a 400 / Failed job.
describe("settle guards (P0 — no corrupt money reaches the ledger)", () => {
  it("rejects a negative gross", () => {
    expect(() => settle(-50_000, 30)).toThrow(MoneyError);
  });
  it("rejects a non-finite gross", () => {
    expect(() => settle(NaN, 30)).toThrow(MoneyError);
    expect(() => settle(Infinity, 30)).toThrow(MoneyError);
  });
  it("rejects a margin above 100%", () => {
    expect(() => settle(100_000, 101)).toThrow(MoneyError);
  });
  it("rejects a negative margin", () => {
    expect(() => settle(100_000, -5)).toThrow(MoneyError);
  });
  it("still accepts the valid boundary cases", () => {
    expect(() => settle(0, 0)).not.toThrow();
    expect(() => settle(100_000, 100)).not.toThrow();
    expect(settle(100_000, 100)).toEqual({ grossRate: 100_000, driverPay: 0, netProfit: 100_000 });
  });
});

describe("settleManual guards (P0)", () => {
  it("rejects driverPay greater than gross (no negative company profit)", () => {
    expect(() => settleManual(100_000, 150_000)).toThrow(MoneyError);
  });
  it("rejects a negative driverPay", () => {
    expect(() => settleManual(100_000, -1)).toThrow(MoneyError);
  });
  it("rejects a negative gross", () => {
    expect(() => settleManual(-1, 0)).toThrow(MoneyError);
  });
});

describe("roundCents", () => {
  it("half-up rounds a fractional cents value", () => {
    expect(roundCents(41666.5)).toBe(41667);
    expect(roundCents(41666.4)).toBe(41666);
    expect(roundCents(100)).toBe(100);
  });
  it("throws on a non-finite value", () => {
    expect(() => roundCents(Infinity)).toThrow(MoneyError);
    expect(() => roundCents(NaN)).toThrow(MoneyError);
  });
});

describe("roundSignedCents", () => {
  it("uses symmetric half-up rounding for loss-making projections", () => {
    expect(roundSignedCents(-10.5)).toBe(-11);
    expect(roundSignedCents(-10.4)).toBe(-10);
    expect(roundSignedCents(10.5)).toBe(11);
  });

  it("rejects non-finite projections", () => {
    expect(() => roundSignedCents(Number.NEGATIVE_INFINITY)).toThrow(MoneyError);
  });
});

describe("splitCents — installment split, last absorbs remainder", () => {
  it("splits an even total evenly", () => {
    expect(splitCents(83334, 2)).toEqual([41667, 41667]);
    expect(splitCents(100000, 4)).toEqual([25000, 25000, 25000, 25000]);
  });
  it("puts the remainder on the LAST part (3-way of 100)", () => {
    expect(splitCents(100, 3)).toEqual([33, 33, 34]);
  });
  it("handles an odd-cent total (last part carries the odd penny)", () => {
    expect(splitCents(1001, 2)).toEqual([501, 500]); // round(500.5)=501 each first, last = 1001-501=500
  });
  it("a single installment returns the whole total", () => {
    expect(splitCents(9999, 1)).toEqual([9999]);
  });
  it("zero total splits to zeros", () => {
    expect(splitCents(0, 3)).toEqual([0, 0, 0]);
  });
  it("INVARIANT: parts always sum back to the exact total (grid)", () => {
    for (let total = 0; total <= 2000; total += 7) {
      for (let parts = 1; parts <= 13; parts++) {
        const split = splitCents(total, parts);
        expect(split.length).toBe(parts);
        expect(split.reduce((a, b) => a + b, 0)).toBe(total);
      }
    }
  });
  it("INVARIANT holds for large/awkward totals", () => {
    for (const [total, parts] of [
      [1_000_003, 7],
      [999_999, 11],
      [500_001, 3],
      [123_457, 5],
    ] as const) {
      expect(splitCents(total, parts).reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
  it("rejects a non-integer total, negative total, or parts < 1", () => {
    expect(() => splitCents(100.5, 2)).toThrow(MoneyError);
    expect(() => splitCents(-100, 2)).toThrow(MoneyError);
    expect(() => splitCents(100, 0)).toThrow(MoneyError);
    expect(() => splitCents(100, 1.5)).toThrow(MoneyError);
  });
});

describe("confirmAllocationCents — exact reviewed P6 allocations", () => {
  it("conserves the Order total and derives each net profit", () => {
    expect(confirmAllocationCents(100_00, [
      { allocatedGrossCents: 60_00, driverPayCents: 42_00 },
      { allocatedGrossCents: 40_00, driverPayCents: 30_00 },
    ])).toEqual([
      { grossRate: 60_00, driverPay: 42_00, netProfit: 18_00 },
      { grossRate: 40_00, driverPay: 30_00, netProfit: 10_00 },
    ]);
  });

  it("rejects a penny gap, floats, and driver overpay", () => {
    expect(() => confirmAllocationCents(100, [{ allocatedGrossCents: 99, driverPayCents: 0 }])).toThrow(MoneyError);
    expect(() => confirmAllocationCents(100, [{ allocatedGrossCents: 100.5, driverPayCents: 0 }])).toThrow(MoneyError);
    expect(() => confirmAllocationCents(100, [{ allocatedGrossCents: 100, driverPayCents: 101 }])).toThrow(MoneyError);
  });
});

describe("settleCarryForward — pay positive once, carry only debt", () => {
  it("pays a positive period in full and closes at zero", () => {
    expect(settleCarryForward(0, 70_00)).toEqual({
      availableCents: 70_00,
      payoutCents: 70_00,
      closingBalanceCents: 0,
    });
  });

  it("uses current earnings against prior debt before paying cash", () => {
    expect(settleCarryForward(-50_00, 80_00)).toEqual({
      availableCents: 30_00,
      payoutCents: 30_00,
      closingBalanceCents: 0,
    });
  });

  it("rolls remaining debt without a negative payout", () => {
    expect(settleCarryForward(-50_00, 20_00)).toEqual({
      availableCents: -30_00,
      payoutCents: 0,
      closingBalanceCents: -30_00,
    });
  });

  it("rejects fractional or unsafe cents", () => {
    expect(() => settleCarryForward(0.5, 10)).toThrow(MoneyError);
    expect(() => settleCarryForward(Number.MAX_SAFE_INTEGER, 1)).toThrow(MoneyError);
  });
});
