import { describe, it, expect } from "vitest";
import { amountAppearsVerbatim, verbatimCandidates } from "./verbatim-amount";

/**
 * verbatim-amount.ts — guard 1 (PR-3). ~68% of financial-extraction errors are numeric
 * HALLUCINATIONS; grounding the amount in the source text is the only defense that catches a
 * plausible fabricated number. Pins every conventional money rendering, the word-boundary
 * negatives (a shorter amount never matches inside a longer digit run), thousands separators,
 * the space-after-$ form, the cents-only edge, and no-float integrity on large values.
 */
describe("amountAppearsVerbatim — money renderings", () => {
  it("verifies $1,234.56 ($ + thousands + cents)", () => {
    expect(amountAppearsVerbatim(123456, "you were paid $1,234.56 today")).toBe(true);
  });
  it("verifies 1,234.56 (thousands + cents, no $)", () => {
    expect(amountAppearsVerbatim(123456, "amount 1,234.56 usd")).toBe(true);
  });
  it("verifies 1234.56 (no separators, cents)", () => {
    expect(amountAppearsVerbatim(123456, "total=1234.56 end")).toBe(true);
  });
  it("verifies $1234.56 ($ + no separators + cents)", () => {
    expect(amountAppearsVerbatim(123456, "paid $1234.56 net")).toBe(true);
  });
  it("verifies $ 1,234.56 (a SPACE after the $)", () => {
    expect(amountAppearsVerbatim(123456, "paid $ 1,234.56 net")).toBe(true);
  });
  it("verifies $ 1234.56 (space after $, no separators)", () => {
    expect(amountAppearsVerbatim(123456, "paid $ 1234.56 net")).toBe(true);
  });
  it("case of surrounding text is irrelevant", () => {
    expect(amountAppearsVerbatim(44000, "PAYMENT AMT $440.00 LINCOLN")).toBe(true);
    expect(amountAppearsVerbatim(44000, "payment amt $440.00 lincoln")).toBe(true);
  });

  it("verifies whole-dollar integer forms when cents%100===0 ($440 / 440 / $ 440)", () => {
    expect(amountAppearsVerbatim(44000, "a flat $440 charge")).toBe(true);
    expect(amountAppearsVerbatim(44000, "a flat 440 charge")).toBe(true);
    expect(amountAppearsVerbatim(44000, "a flat $ 440 charge")).toBe(true);
    expect(amountAppearsVerbatim(123400, "wire $1,234 net")).toBe(true);
    expect(amountAppearsVerbatim(123400, "wire 1234 net")).toBe(true);
  });

  it("does NOT accept a bare integer form for a FRACTIONAL amount", () => {
    // $440.56 is NOT verified by a bare "440" in the text (only the .56 forms count).
    expect(amountAppearsVerbatim(44056, "some 440 tokens around")).toBe(false);
    expect(amountAppearsVerbatim(44056, "the real $440.56 line")).toBe(true);
  });
});

describe("amountAppearsVerbatim — word-boundary negatives", () => {
  it("$44 does NOT match inside 440.00", () => {
    // 4400 cents = $44.00; its integer form "44" must not match inside "440.00".
    expect(amountAppearsVerbatim(4400, "line total 440.00 end")).toBe(false);
  });
  it("1234 does NOT match inside 123456", () => {
    expect(amountAppearsVerbatim(123400, "reference 123456 here")).toBe(false);
  });
  it("$440.00 does NOT match inside $1,440.00 (longer amount)", () => {
    expect(amountAppearsVerbatim(44000, "grand total $1,440.00 only")).toBe(false);
  });
  it("440.00 does NOT match the tail of 2,440.00", () => {
    expect(amountAppearsVerbatim(44000, "sum 2,440.00 net")).toBe(false);
  });
  it("a whole-dollar $1,234 does NOT verify against a $1,234.56 in the text (different amount)", () => {
    expect(amountAppearsVerbatim(123400, "total $1,234.56 only")).toBe(false);
  });
  it("234.56 does NOT match inside 1,234.56 (comma-prefixed fragment)", () => {
    // 23456 cents = $234.56; it must not match the ",234.56" fragment of "$1,234.56".
    expect(amountAppearsVerbatim(23456, "paid $1,234.56 total")).toBe(false);
  });

  // SKEPTIC-CAUGHT BOOKING BYPASS (PR-3 review): the whole-dollar right boundary must also
  // reject a comma that starts another THOUSANDS GROUP — without it, an LLM-hallucinated
  // per-load amount could "verify" against a bulk total in the text and reach 'exact'.
  it("$1,000 does NOT ground against $1,000,000.00 (thousands-group continuation)", () => {
    expect(amountAppearsVerbatim(100_000, "total $1,000,000.00 this week")).toBe(false);
  });
  it("$3.00 (integer form 3) does NOT ground against $3,500", () => {
    expect(amountAppearsVerbatim(300, "invoice paid $3,500")).toBe(false);
  });
  it("$25,000,000 does NOT verify a fabricated $25,000,000-prefix amount", () => {
    expect(amountAppearsVerbatim(2_500_000_00, "volume $25,000,000 processed")).toBe(false);
  });
  it("a PROSE comma after a whole-dollar amount stays legal ($500, thanks)", () => {
    expect(amountAppearsVerbatim(50_000, "we sent $500, thanks")).toBe(true);
    expect(amountAppearsVerbatim(100_000, "$1,000, and more to come")).toBe(true);
    // A comma followed by fewer than 3 digits is prose too ("$500, 2nd payment").
    expect(amountAppearsVerbatim(50_000, "$500, 2nd payment")).toBe(true);
  });

  // GOLDEN-CORPUS CATCH (cox-csv comma-verbatim class): a CSV DELIMITER comma must not be
  // read as a thousands separator — the old blanket left-comma rejection flagged every
  // comma-delimited amount unverified and silently killed cox-csv auto-booking.
  it("CSV delimiter: an amount after an ID field's comma verifies (10575115856,300.00)", () => {
    expect(amountAppearsVerbatim(30_000, "10575115856,300.00,08/22/2026")).toBe(true);
    expect(amountAppearsVerbatim(45_050, "Manheim,10575111367,450.50,08/22/2026")).toBe(true);
  });
  it("CSV delimiter at line start / after a non-digit field verifies", () => {
    expect(amountAppearsVerbatim(30_000, "order,300.00,done")).toBe(true);
    expect(amountAppearsVerbatim(30_000, "300.00,08/22/2026")).toBe(true);
  });
  it("but a THOUSANDS-separator comma is still a fragment (never verifies the tail)", () => {
    expect(amountAppearsVerbatim(23_456, "paid $1,234.56 total")).toBe(false); // 1–3 digit group
    expect(amountAppearsVerbatim(56_789, "grand total 1,234,567.89 wired")).toBe(false); // middle group (,ddd,)
    expect(amountAppearsVerbatim(50_000, "invoice paid $3,500")).toBe(false); // $3,500 tail "500"
  });
});

describe("amountAppearsVerbatim — a CSV delimiter is not a thousands separator", () => {
  it("grounds an amount whose PRECEDING cell ends in a fractional '.00' (real Cox row)", () => {
    // ",,0.00,550.00,550.00,BASE" — the previous cell's "00" was read as a thousands group, so
    // every Cox CSV row came back unverified and could never auto-book (billing audit 2026-08-17).
    const row = "JKX LOGISTICS LLC - PA,90281,63017093,USD,1550.00,10639029730,13-AUG-26,550.00,USD,,0.00,550.00,550.00,BASE";
    expect(amountAppearsVerbatim(55000, row)).toBe(true);
  });

  it("STILL refuses a bare amount that only appears inside a grouped total", () => {
    // The protection this boundary exists for: a fabricated per-load "$550.00" must not ground
    // itself against the batch "$1,550.00".
    expect(amountAppearsVerbatim(55000, "Payment Amount 1,550.00")).toBe(false);
    expect(amountAppearsVerbatim(300, "Total due $3,500")).toBe(false);
  });
});

describe("amountAppearsVerbatim — edges", () => {
  it("cents-only: 50 cents renders as $0.50 / 0.50", () => {
    expect(amountAppearsVerbatim(50, "a fee of $0.50 applied")).toBe(true);
    expect(amountAppearsVerbatim(50, "a fee of 0.50 applied")).toBe(true);
    // 50 cents is NOT a whole dollar, so a bare "0" or "50" must not verify it.
    expect(amountAppearsVerbatim(50, "row 50 of the table")).toBe(false);
  });

  it("no-float integrity on large values ($1,234,567.89)", () => {
    // 123456789 cents — derived by integer division, so no binary-float drift.
    expect(verbatimCandidates(123456789)).toContain("$1,234,567.89");
    expect(verbatimCandidates(123456789)).toContain("1,234,567.89");
    expect(amountAppearsVerbatim(123456789, "grand total $1,234,567.89 wow")).toBe(true);
    // A value a naive cents/100 could drift on still lands exactly.
    expect(amountAppearsVerbatim(99999999, "paid $999,999.99 final")).toBe(true);
  });

  it("returns false for empty text / non-string", () => {
    expect(amountAppearsVerbatim(44000, "")).toBe(false);
    // @ts-expect-error — defensive on a non-string caller
    expect(amountAppearsVerbatim(44000, null)).toBe(false);
  });

  it("returns false (no candidates) for a non-positive / non-integer amount (out of contract)", () => {
    expect(verbatimCandidates(0)).toHaveLength(0);
    expect(verbatimCandidates(-44000)).toHaveLength(0);
    expect(verbatimCandidates(44000.5)).toHaveLength(0);
    expect(amountAppearsVerbatim(0, "$0.00 here")).toBe(false);
  });

  it("candidate set for a whole-dollar amount includes both cents and integer forms", () => {
    const c = verbatimCandidates(44000);
    expect(c).toContain("$440.00");
    expect(c).toContain("440.00");
    expect(c).toContain("$440");
    expect(c).toContain("440");
    expect(c).toContain("$ 440.00");
  });
});
