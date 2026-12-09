import { describe, it, expect } from "vitest";

// Pure-calc tests — stub the db import so the module is side-effect-free.
import { vi } from "vitest";
vi.mock("@/lib/db", () => ({ default: {} }));

import {
  computePayable,
  grossPay,
  totalWithheld,
  loadLinesFromPay,
  sortSettlementLoadsOldestFirst,
  parsePeriod,
  canTransition,
  installmentIndexFor,
  installmentLabel,
  drawWouldOvershoot,
  type DraftLine,
} from "./settlement";
import {
  DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS,
  settlementBasisResolution,
} from "./settlement-eligibility-basis";

const load = (amountCents: number): DraftLine => ({ kind: "load", loadId: "l", label: "L", amountCents });
const deduct = (amountCents: number): DraftLine => ({ kind: "deduction", loadId: null, label: "D", amountCents });
const advance = (amountCents: number): DraftLine => ({ kind: "advance", loadId: null, label: "A", amountCents });

describe("computePayable — load lines add, deduction/advance subtract", () => {
  it("sums load lines with no deductions", () => {
    expect(computePayable([load(70000), load(50000)])).toBe(120000);
  });

  it("subtracts deductions and advances from the load total", () => {
    // 70000 + 50000 earned, minus 20000 deduction, minus 30000 advance = 70000
    expect(computePayable([load(70000), load(50000), deduct(20000), advance(30000)])).toBe(70000);
  });

  it("reconciles exactly: payable === grossPay - totalWithheld", () => {
    const lines = [load(70000), load(45500), deduct(12500), advance(8000)];
    expect(computePayable(lines)).toBe(grossPay(lines) - totalWithheld(lines));
  });

  it("returns a NEGATIVE payable when withholdings exceed earnings (carry-forward, not clamped)", () => {
    // driver earned 30000 but a 50000 advance is being recovered → owes 20000
    expect(computePayable([load(30000), advance(50000)])).toBe(-20000);
  });

  it("is zero for an empty statement", () => {
    expect(computePayable([])).toBe(0);
  });

  it("keeps a waived recurring magnitude visible but excludes it from payable", () => {
    const waived = { ...deduct(20_00), waived: true };
    expect(computePayable([load(100_00), waived])).toBe(100_00);
    expect(totalWithheld([waived])).toBe(0);
  });
});

describe("grossPay / totalWithheld", () => {
  it("grossPay counts only load lines", () => {
    expect(grossPay([load(70000), deduct(20000), advance(30000)])).toBe(70000);
  });
  it("totalWithheld counts only deduction + advance lines", () => {
    expect(totalWithheld([load(70000), deduct(20000), advance(30000)])).toBe(50000);
  });
});

describe("parsePeriod — end is inclusive through end-of-day (regression: statement showed 0)", () => {
  it("pushes a date-only periodEnd to 23:59:59.999 UTC so same-day loads are included", () => {
    const p = parsePeriod("2026-06-22", "2026-06-29")!;
    expect(p.end.toISOString()).toBe("2026-06-29T23:59:59.999Z");
    // A load delivered/created at 18:54 on the end day now falls INSIDE the window.
    const sameDayLoad = new Date("2026-06-29T18:54:13.576Z");
    expect(sameDayLoad.getTime()).toBeLessThanOrEqual(p.end.getTime());
    expect(sameDayLoad.getTime()).toBeGreaterThanOrEqual(p.start.getTime());
  });

  it("start stays at midnight (correct inclusive lower bound)", () => {
    const p = parsePeriod("2026-06-22", "2026-06-29")!;
    expect(p.start.toISOString()).toBe("2026-06-22T00:00:00.000Z");
  });

  it("requires semantic YYYY-MM-DD date days, not timestamps", () => {
    expect(parsePeriod("2026-06-22T08:00:00Z", "2026-06-29")).toBeNull();
    expect(parsePeriod("2026-06-22", "2026-06-29T12:00:00Z")).toBeNull();
  });

  it("returns null for an inverted, invalid, or impossible range", () => {
    expect(parsePeriod("2026-06-29", "2026-06-22")).toBeNull();
    expect(parsePeriod("not-a-date", "2026-06-29")).toBeNull();
    expect(parsePeriod("2026-02-30", "2026-03-01")).toBeNull();
    expect(parsePeriod("2026-02-29", "2026-03-01")).toBeNull();
    expect(parsePeriod("2026-13-01", "2026-13-07")).toBeNull();
  });

  it("accepts real leap-day periods", () => {
    const p = parsePeriod("2028-02-29", "2028-02-29")!;
    expect(p.start.toISOString()).toBe("2028-02-29T00:00:00.000Z");
    expect(p.end.toISOString()).toBe("2028-02-29T23:59:59.999Z");
  });
});

describe("canTransition — settlement state machine (P1-hardening)", () => {
  it("allows the forward path Draft→Finalized→Paid", () => {
    expect(canTransition("Draft", "Finalized")).toBe(true);
    expect(canTransition("Finalized", "Paid")).toBe(true);
  });
  it("allows voiding from Draft, Finalized, and Paid", () => {
    expect(canTransition("Draft", "Voided")).toBe(true);
    expect(canTransition("Finalized", "Voided")).toBe(true);
    expect(canTransition("Paid", "Voided")).toBe(true);
  });
  it("rejects reopening a locked statement (the lock guarantee)", () => {
    expect(canTransition("Finalized", "Draft")).toBe(false);
    expect(canTransition("Paid", "Draft")).toBe(false);
    expect(canTransition("Paid", "Finalized")).toBe(false);
  });
  it("rejects skipping Finalize (Draft→Paid)", () => {
    expect(canTransition("Draft", "Paid")).toBe(false);
  });
  it("treats Voided as terminal", () => {
    expect(canTransition("Voided", "Draft")).toBe(false);
    expect(canTransition("Voided", "Finalized")).toBe(false);
    expect(canTransition("Voided", "Paid")).toBe(false);
  });
  it("allows a same-state no-op (metadata-only edit)", () => {
    expect(canTransition("Draft", "Draft")).toBe(true);
    expect(canTransition("Paid", "Paid")).toBe(true);
  });
});

describe("loadLinesFromPay", () => {
  it("maps pay rows to positive load lines preserving loadId + cents", () => {
    const lines = loadLinesFromPay([
      { loadId: "l1", label: "Load 1 LA→PHX", driverPay: 70000 },
      { loadId: "l2", label: "Load 2 PHX→DAL", driverPay: 50000 },
    ]);
    expect(lines).toEqual([
      { kind: "load", loadId: "l1", label: "Load 1 LA→PHX", amountCents: 70000 },
      { kind: "load", loadId: "l2", label: "Load 2 PHX→DAL", amountCents: 50000 },
    ]);
  });
});

describe("sortSettlementLoadsOldestFirst", () => {
  it("orders by the effective earned date and uses createdAt for legacy null delivery dates", () => {
    const rows = [
      { id: "dated-new", deliveryDate: new Date("2026-08-08T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z") },
      { id: "legacy-old", deliveryDate: null, createdAt: new Date("2026-08-02T00:00:00Z") },
      { id: "dated-mid", deliveryDate: new Date("2026-08-05T00:00:00Z"), createdAt: new Date("2026-08-03T00:00:00Z") },
    ];

    expect(sortSettlementLoadsOldestFirst(rows, "deliveryDate").map((row) => row.id)).toEqual([
      "legacy-old",
      "dated-mid",
      "dated-new",
    ]);
  });

  it("uses the id as a deterministic tie-breaker without mutating the input", () => {
    const sameDay = new Date("2026-08-08T00:00:00Z");
    const rows = [
      { id: "b", deliveryDate: sameDay, createdAt: sameDay },
      { id: "a", deliveryDate: sameDay, createdAt: sameDay },
    ];

    expect(sortSettlementLoadsOldestFirst(rows, "deliveryDate").map((row) => row.id)).toEqual(["a", "b"]);
    expect(rows.map((row) => row.id)).toEqual(["b", "a"]);
  });

  it("orders by pickup date when the org basis is pickupDate", () => {
    const rows = [
      {
        id: "delivery-earlier",
        pickupDate: new Date("2026-08-04T00:00:00Z"),
        deliveryDate: new Date("2026-08-01T00:00:00Z"),
        createdAt: new Date("2026-07-31T00:00:00Z"),
      },
      {
        id: "pickup-earlier",
        pickupDate: new Date("2026-08-02T00:00:00Z"),
        deliveryDate: new Date("2026-08-10T00:00:00Z"),
        createdAt: new Date("2026-08-01T00:00:00Z"),
      },
      {
        id: "pickup-missing",
        pickupDate: null,
        deliveryDate: new Date("2026-08-03T00:00:00Z"),
        createdAt: new Date("2026-08-01T00:00:00Z"),
      },
    ];

    expect(sortSettlementLoadsOldestFirst(rows, "pickupDate").map((row) => row.id)).toEqual([
      "pickup-earlier",
      "pickup-missing",
      "delivery-earlier",
    ]);
  });
});

describe("settlement eligibility default", () => {
  it("uses JKX pickup-date policy when the org has not saved an override", () => {
    expect(DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS).toBe("pickupDate");
  });
});

describe("settlementBasisResolution", () => {
  it("uses deliveryDate then createdAt for delivery-basis orgs", () => {
    const createdAt = new Date("2026-08-01T00:00:00Z");
    const deliveryDate = new Date("2026-08-03T00:00:00Z");
    expect(settlementBasisResolution({
      pickupDate: new Date("2026-08-02T00:00:00Z"),
      deliveryDate,
      createdAt,
    }, "deliveryDate")).toEqual({ date: deliveryDate, source: "deliveryDate", usedFallback: false });
    expect(settlementBasisResolution({
      pickupDate: null,
      deliveryDate: null,
      createdAt,
    }, "deliveryDate")).toEqual({ date: createdAt, source: "createdAt", usedFallback: true });
  });

  it("uses pickupDate then deliveryDate then createdAt for pickup-basis orgs", () => {
    const createdAt = new Date("2026-08-01T00:00:00Z");
    const pickupDate = new Date("2026-08-02T00:00:00Z");
    const deliveryDate = new Date("2026-08-03T00:00:00Z");
    expect(settlementBasisResolution({ pickupDate, deliveryDate, createdAt }, "pickupDate")).toEqual({
      date: pickupDate,
      source: "pickupDate",
      usedFallback: false,
    });
    expect(settlementBasisResolution({ pickupDate: null, deliveryDate, createdAt }, "pickupDate")).toEqual({
      date: deliveryDate,
      source: "deliveryDate",
      usedFallback: true,
    });
    expect(settlementBasisResolution({ pickupDate: null, deliveryDate: null, createdAt }, "pickupDate")).toEqual({
      date: createdAt,
      source: "createdAt",
      usedFallback: true,
    });
  });
});

// ─── Phase S stage 2 — installment labeling ──────────────────────────────────

describe("installmentIndexFor — which draw (1-based) the NEXT installment is", () => {
  it("K = 1 on a fresh plan, advancing one per finalized draw", () => {
    // total 83334 / 2 → per 41667. Nothing applied → next is draw 1.
    expect(installmentIndexFor({ installments: 2, perInstallmentCents: 41667, appliedCents: 0 })).toBe(1);
    // one draw applied → next is draw 2.
    expect(installmentIndexFor({ installments: 2, perInstallmentCents: 41667, appliedCents: 41667 })).toBe(2);
  });

  it("uniform draws walk 1..N across a plan", () => {
    const per = 25000; // 100000 / 4
    expect(installmentIndexFor({ installments: 4, perInstallmentCents: per, appliedCents: 0 })).toBe(1);
    expect(installmentIndexFor({ installments: 4, perInstallmentCents: per, appliedCents: 25000 })).toBe(2);
    expect(installmentIndexFor({ installments: 4, perInstallmentCents: per, appliedCents: 50000 })).toBe(3);
    expect(installmentIndexFor({ installments: 4, perInstallmentCents: per, appliedCents: 75000 })).toBe(4);
  });

  it("CAPS at N even when a rounded-UP final draw over-fills perInstallment", () => {
    // total 100, 3 installments → [33,33,34], per 33. After two 33 draws
    // applied=66; round(66/33)=2 → next 3 (=N), not 3+1. And once the final 34
    // is applied (applied=100), round(100/33)=3 → still capped at N=3.
    expect(installmentIndexFor({ installments: 3, perInstallmentCents: 33, appliedCents: 66 })).toBe(3);
    expect(installmentIndexFor({ installments: 3, perInstallmentCents: 33, appliedCents: 100 })).toBe(3);
  });

  it("degenerate zero-per plan reports draw 1", () => {
    expect(installmentIndexFor({ installments: 1, perInstallmentCents: 0, appliedCents: 0 })).toBe(1);
  });
});

describe("installmentLabel", () => {
  it('formats "<description> (installment K/N)"', () => {
    expect(installmentLabel("Penalty", { installments: 2, perInstallmentCents: 41667, appliedCents: 0 })).toBe(
      "Penalty (installment 1/2)"
    );
    expect(installmentLabel("Penalty", { installments: 2, perInstallmentCents: 41667, appliedCents: 41667 })).toBe(
      "Penalty (installment 2/2)"
    );
  });
});

// ─── Phase S stage 2 — finalize overshoot guard (the invariant predicate) ─────

describe("drawWouldOvershoot — appliedCents may NEVER exceed totalAmountCents", () => {
  it("false when the draw fits under the total (a normal installment)", () => {
    expect(drawWouldOvershoot({ totalAmountCents: 100000, appliedCents: 0 }, 25000)).toBe(false);
    expect(drawWouldOvershoot({ totalAmountCents: 100000, appliedCents: 75000 }, 25000)).toBe(false);
  });
  it("false on an EXACT close (final installment lands on the total)", () => {
    expect(drawWouldOvershoot({ totalAmountCents: 100, appliedCents: 66 }, 34)).toBe(false);
  });
  it("true when a stale draw would push applied PAST the total", () => {
    // plan advanced to 90000 on another statement; this stale draft still carries
    // a 25000 draw → 115000 > 100000 → must fail the finalize, never clamp.
    expect(drawWouldOvershoot({ totalAmountCents: 100000, appliedCents: 90000 }, 25000)).toBe(true);
  });
  it("true by a single cent (strict > total)", () => {
    expect(drawWouldOvershoot({ totalAmountCents: 100, appliedCents: 100 }, 1)).toBe(true);
    expect(drawWouldOvershoot({ totalAmountCents: 100, appliedCents: 67 }, 34)).toBe(true);
  });
});
