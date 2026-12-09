import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import { balanceFromLines, contributionCents, releaseCents } from "./derive";

const plan = { status: "Active", targetCents: 100_000, perSettlementCents: 25_000 };

describe("escrow arithmetic — the per-statement cap and the target", () => {
  it("withholds the cap until the last step, then only the remainder, then nothing", () => {
    expect(contributionCents(plan, 0)).toBe(25_000);
    expect(contributionCents(plan, 75_000)).toBe(25_000);
    expect(contributionCents(plan, 90_000)).toBe(10_000);
    expect(contributionCents(plan, 100_000)).toBe(0);
    expect(contributionCents(plan, 120_000)).toBe(0);
  });
  it("a Paused or Closed plan withholds nothing", () => {
    expect(contributionCents({ ...plan, status: "Paused" }, 0)).toBe(0);
    expect(contributionCents({ ...plan, status: "Closed" }, 0)).toBe(0);
  });
  it("a release never exceeds the balance", () => {
    expect(releaseCents(50_000, 80_000)).toBe(50_000);
    expect(releaseCents(50_000, 20_000)).toBe(20_000);
    expect(releaseCents(0, 20_000)).toBe(0);
  });
  it("the balance folds contributions minus releases, skips waived contributions, and refuses an over-release", () => {
    expect(balanceFromLines([
      { sourceType: "escrow-contribution", amountCents: 25_000, waived: false },
      { sourceType: "escrow-contribution", amountCents: 25_000, waived: true },
      { sourceType: "escrow-release", amountCents: 10_000, waived: false },
      { sourceType: "recurring", amountCents: 999, waived: false },
    ])).toEqual({ balanceCents: 15_000, contributedCents: 25_000, releasedCents: 10_000 });
    expect(() => balanceFromLines([{ sourceType: "escrow-release", amountCents: 1, waived: false }])).toThrow(MoneyError);
  });
  it("refuses garbage cents (C-5)", () => {
    expect(() => contributionCents({ ...plan, perSettlementCents: 12.5 }, 0)).toThrow(MoneyError);
    expect(() => releaseCents(-1, 0)).toThrow(MoneyError);
  });
});
