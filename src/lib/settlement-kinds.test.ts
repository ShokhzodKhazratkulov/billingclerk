import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  SETTLEMENT_LINE_KINDS,
  EARNING_KINDS,
  WITHHOLDING_KINDS,
  isEarningKind,
  isWithholdingKind,
} from "./settlement-kinds";
import { computePayable, grossPay, totalWithheld, totalsFor } from "./settlement";
import { mapSettlementToBill, type BillSettlement } from "./qbo/bill-mapper";

/**
 * The regression this file exists to prevent (Trip Operations PR 0-A).
 *
 * `SettlementLine.kind` is the SIGN DISCRIMINATOR for settlement money, not a
 * label. Before this refactor the canonical expression was
 * `l.kind === "load" ? sum + l.amountCents : sum - l.amountCents`, repeated at
 * 22 places. A second earning kind added to the union without revisiting each
 * one lands on the ELSE branch and SUBTRACTS: a $2,408 trip earning posts as
 * −$2,408, a $4,816 error on a single line.
 *
 * It is a silent failure. The QBO reconciliation guard
 * (`mappedCents !== payout`, src/lib/qbo/bill-mapper.ts) cannot catch it,
 * because both sides of that comparison derive from the same `computePayable`.
 * The Bill balances perfectly against a wrong number.
 *
 * So the sign of a trip earning is asserted directly, at every layer that
 * computes or renders money.
 */
/** The NEWEST migration that re-issues SettlementLine_kind_check — the CHECK
 *  is DROP + ADD-ed whenever a kind is added (20260811180000 added "trip",
 *  20260907180000 added "escrow-release"), so lockstep must read the last one. */
function latestKindCheckMigration(): string {
  const dir = path.join(process.cwd(), "prisma/migrations");
  let found: string | null = null;
  for (const name of readdirSync(dir).sort()) {
    const file = path.join(dir, name, "migration.sql");
    let sql: string;
    try { sql = readFileSync(file, "utf8"); } catch { continue; }
    if (sql.includes('ADD CONSTRAINT "SettlementLine_kind_check"')) found = file;
  }
  if (!found) throw new Error("no migration defines SettlementLine_kind_check");
  return found;
}
const MIGRATION_PATH = latestKindCheckMigration();

describe("settlement kinds — earning vs withholding membership", () => {
  it("load, trip and escrow-release are earnings; everything else is a withholding", () => {
    expect(isEarningKind("load")).toBe(true);
    expect(isEarningKind("trip")).toBe(true);
    // Wave D ACC-8: the driver's own escrow paid back. The plan named this
    // exact addition as the $4,816-swing habitat; it lands here WITH its sign.
    expect(isEarningKind("escrow-release")).toBe(true);
    expect(isWithholdingKind("escrow-release")).toBe(false);
    for (const kind of ["deduction", "advance", "cod-collected"]) {
      expect(isEarningKind(kind), kind).toBe(false);
      expect(isWithholdingKind(kind), kind).toBe(true);
    }
  });

  it("every declared kind is classified exactly once", () => {
    // THE guard: a kind added to the vocabulary (and to the migration) but not
    // to either sign set must fail HERE. computePayable has only two branches,
    // so an unclassified kind silently becomes a subtraction — a $2,408 earning
    // posting as −$2,408, the exact defect this module exists to prevent.
    //
    // This must compare two INDEPENDENTLY declared sets. An earlier version
    // asserted `isEarningKind(k) !== isWithholdingKind(k)` while
    // isWithholdingKind was defined as `!isEarningKind`; that is `x !== !x`,
    // true for every string, and it caught nothing.
    const union = [...EARNING_KINDS, ...WITHHOLDING_KINDS].sort();
    expect(union).toEqual([...SETTLEMENT_LINE_KINDS].sort());

    const overlap = [...EARNING_KINDS].filter((k) => WITHHOLDING_KINDS.has(k));
    expect(overlap, "a kind cannot both add and subtract").toEqual([]);
  });

  it("the classification guard actually fires on an unclassified kind", () => {
    // Prove the assertion above is not another tautology, by simulating the
    // omission it is meant to catch: a new kind in the vocabulary, absent from
    // both sign sets.
    const vocabularyWithNewKind = [...SETTLEMENT_LINE_KINDS, "detention"].sort();
    const union = [...EARNING_KINDS, ...WITHHOLDING_KINDS].sort();
    expect(union).not.toEqual(vocabularyWithNewKind);
    // And such a kind is classified as neither.
    expect(isEarningKind("detention")).toBe(false);
    expect(isWithholdingKind("detention")).toBe(false);
  });

  it("an unknown kind is never treated as an earning", () => {
    // Deliberately NOT called "fail-closed": at runtime an unrecognised kind
    // falls to computePayable's else branch and SUBTRACTS, which is a silent
    // wrong number with the sign flipped — the same failure mode as the bug
    // this module fixes, not a safe default. What actually keeps such a value
    // from existing is the DB CHECK (SettlementLine_kind_check), and what keeps
    // the CHECK and this file in step is the lockstep test below. This case
    // only pins that a typo can never accidentally ADD money.
    expect(isEarningKind("bonus")).toBe(false);
    expect(isEarningKind("")).toBe(false);
    expect(isEarningKind("LOAD")).toBe(false);
  });

  it("EARNING_KINDS is a subset of the declared vocabulary", () => {
    for (const kind of EARNING_KINDS) {
      expect(SETTLEMENT_LINE_KINDS).toContain(kind as (typeof SETTLEMENT_LINE_KINDS)[number]);
    }
  });
});

describe("settlement kinds — LOCKSTEP with SettlementLine_kind_check", () => {
  it("the migration's CHECK vocabulary equals SETTLEMENT_LINE_KINDS", () => {
    const sql = readFileSync(MIGRATION_PATH, "utf8");
    const add = sql.slice(sql.indexOf('ADD CONSTRAINT "SettlementLine_kind_check"'));
    const inGroup = /\bIN\s*\(([^)]*)\)/.exec(add);
    expect(inGroup, "no IN (...) set found in the ADD CONSTRAINT").not.toBeNull();
    const literals = Array.from(inGroup![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
    expect([...literals].sort()).toEqual([...SETTLEMENT_LINE_KINDS].sort());
  });
});

describe("the sign of a trip earning", () => {
  // The canonical case from the plan: a trip earning and one deduction.
  const TRIP_PAY = 240_800; // $2,408.00
  const DEDUCTION = 20_000; // $200.00

  it("computePayable ADDS a trip line", () => {
    const lines = [
      { kind: "trip" as const, amountCents: TRIP_PAY },
      { kind: "deduction" as const, amountCents: DEDUCTION },
    ];
    // Before the refactor this returned -260_800.
    expect(computePayable(lines)).toBe(220_800);
  });

  it("a trip line and a load line of equal value are worth the same", () => {
    const asLoad = computePayable([{ kind: "load", amountCents: TRIP_PAY }]);
    const asTrip = computePayable([{ kind: "trip", amountCents: TRIP_PAY }]);
    expect(asTrip).toBe(asLoad);
    expect(asTrip).toBe(TRIP_PAY);
  });

  it("grossPay counts trip earnings", () => {
    expect(
      grossPay([
        { kind: "load", amountCents: 100_000 },
        { kind: "trip", amountCents: TRIP_PAY },
        { kind: "deduction", amountCents: DEDUCTION },
      ])
    ).toBe(340_800);
  });

  it("totalWithheld excludes trip earnings", () => {
    expect(
      totalWithheld([
        { kind: "trip", amountCents: TRIP_PAY },
        { kind: "deduction", amountCents: DEDUCTION },
        { kind: "advance", amountCents: 5_000 },
      ])
    ).toBe(25_000);
  });

  it("a statement containing a trip line reconciles: gross − withheld === payable", () => {
    // The invariant a driver checks by hand on the printed statement.
    const lines = [
      { kind: "load" as const, amountCents: 100_000 },
      { kind: "trip" as const, amountCents: TRIP_PAY },
      { kind: "deduction" as const, amountCents: DEDUCTION },
      { kind: "advance" as const, amountCents: 5_000 },
    ];
    expect(grossPay(lines) - totalWithheld(lines)).toBe(computePayable(lines));
  });

  it("totalsFor agrees with the primitives on a mixed statement", () => {
    const stored = [
      { kind: "load", amountCents: 100_000 },
      { kind: "trip", amountCents: TRIP_PAY },
      { kind: "deduction", amountCents: DEDUCTION, waivedAt: null },
    ];
    const totals = totalsFor(stored);
    expect(totals.grossPayCents).toBe(340_800);
    expect(totals.withheldCents).toBe(DEDUCTION);
    expect(totals.payableCents).toBe(320_800);
  });

  it("waiving cannot be used to erase an earning", () => {
    // `waived` is a withholding concept. If it suppressed earnings too, a
    // stray flag on a trip line would silently drop the driver's pay.
    const waivedTrip = computePayable([{ kind: "trip", amountCents: TRIP_PAY, waived: true }]);
    expect(waivedTrip).toBe(TRIP_PAY);
    const waivedDeduction = computePayable([
      { kind: "trip", amountCents: TRIP_PAY },
      { kind: "deduction", amountCents: DEDUCTION, waived: true },
    ]);
    expect(waivedDeduction).toBe(TRIP_PAY);
  });
});

describe("QBO Bill mapping with a trip earning", () => {
  // A modern (post-v1-ledger) settlement: `ledgerVersion` is null and the
  // frozen payout fields are ABSENT, so mapSettlementToBill derives the payout
  // from computePayable — which is exactly the path a trip earning flows down.
  const settlement: BillSettlement = {
    id: "stl_trip_1",
    driverId: "drv_1",
    status: "Finalized",
    periodStart: new Date("2026-05-12T00:00:00Z"),
    periodEnd: new Date("2026-05-17T00:00:00Z"),
    statementNumber: 42,
    payrollId: "PR-42",
    ledgerVersion: null,
  };

  it("posts the trip earning ONCE, positively, and balances to the payout", () => {
    const lines = [
      { kind: "trip" as const, label: "Trip T-2041", amountCents: 240_800 },
      { kind: "deduction" as const, label: "Fuel", amountCents: 20_000 },
    ];
    const bill = mapSettlementToBill(settlement, lines, "vendor_1", "acct_1");
    const billLines = bill.Line as Array<Record<string, unknown>>;

    // One aggregate positive line (grossPay) + one negative deduction line.
    // Before the fix the trip fell through the deduction loop and was ALSO
    // pushed as a negative — and mappedCents still matched payout, because
    // payout derives from the same computePayable. The count is the assertion
    // that catches it.
    expect(billLines).toHaveLength(2);
    expect(Number(billLines[0].Amount)).toBe(2408);
    expect(Number(billLines[1].Amount)).toBe(-200);

    // mapSettlementToBill throws MoneyError if the lines do not sum to payout.
    const total = billLines.reduce((s, l) => s + Number(l.Amount), 0);
    expect(total).toBeCloseTo(2208, 2);
  });

  it("a trip-only statement maps to a single positive line", () => {
    const bill = mapSettlementToBill(
      settlement,
      [{ kind: "trip" as const, label: "Trip T-2041", amountCents: 240_800 }],
      "vendor_1",
      "acct_1"
    );
    const billLines = bill.Line as Array<Record<string, unknown>>;
    expect(billLines).toHaveLength(1);
    expect(Number(billLines[0].Amount)).toBe(2408);
  });
});

describe("the sign of an escrow release (Wave D ACC-8)", () => {
  const RELEASE = 150_000; // $1,500.00 of the driver's own money coming back
  const CONTRIBUTION = 25_000; // this statement's escrow withholding (a plain deduction)

  it("computePayable ADDS an escrow-release line and SUBTRACTS the contribution", () => {
    expect(computePayable([
      { kind: "escrow-release" as const, amountCents: RELEASE },
      { kind: "deduction" as const, amountCents: CONTRIBUTION },
    ])).toBe(125_000);
    // The wrong sign would be −175_000: a $3,000 swing on one line.
    expect(computePayable([{ kind: "escrow-release" as const, amountCents: RELEASE }])).toBe(RELEASE);
  });

  it("grossPay counts it, totalWithheld does not, totalsFor reconciles, waiving cannot erase it", () => {
    const lines = [
      { kind: "load" as const, amountCents: 100_000 },
      { kind: "escrow-release" as const, amountCents: RELEASE },
      { kind: "deduction" as const, amountCents: CONTRIBUTION },
    ];
    expect(grossPay(lines)).toBe(250_000);
    expect(totalWithheld(lines)).toBe(CONTRIBUTION);
    expect(grossPay(lines) - totalWithheld(lines)).toBe(computePayable(lines));
    const totals = totalsFor(lines.map((l) => ({ ...l, waivedAt: null })));
    expect(totals).toEqual({ grossPayCents: 250_000, withheldCents: CONTRIBUTION, payableCents: 225_000 });
    expect(computePayable([{ kind: "escrow-release" as const, amountCents: RELEASE, waived: true }])).toBe(RELEASE);
  });

  it("the QBO Bill posts the release ONCE, inside the positive aggregate, and balances", () => {
    const settlement: BillSettlement = {
      id: "stl_escrow_1", driverId: "drv_1", status: "Finalized",
      periodStart: new Date("2026-09-01T00:00:00Z"), periodEnd: new Date("2026-09-07T00:00:00Z"),
      statementNumber: 7, payrollId: "PR-7", ledgerVersion: null,
    };
    const bill = mapSettlementToBill(settlement, [
      { kind: "load" as const, label: "Load 1", amountCents: 100_000 },
      { kind: "escrow-release" as const, label: "Escrow release", amountCents: RELEASE },
      { kind: "deduction" as const, label: "Escrow contribution", amountCents: CONTRIBUTION },
    ], "vendor_1", "acct_1");
    const billLines = bill.Line as Array<Record<string, unknown>>;
    expect(billLines).toHaveLength(2);
    expect(Number(billLines[0].Amount)).toBe(2500);
    expect(Number(billLines[1].Amount)).toBe(-250);
  });
});
