/**
 * carsarrive-payment adapter — its own suite.
 *
 * Split out of adapters.test.ts (2026-08-03): appending this block pushed that file to 624
 * lines, past the MAX_LOC=600 ratchet that scripts/check-loc.mjs enforces as a CI hard gate.
 * Per docs/ENGINEERING_STANDARDS.md ("Limits") the rule is SPLIT, not re-pin — and this block
 * is self-contained (it touches only carsarrivePaymentAdapter, none of the shared harness),
 * so it is the clean seam.
 */
import { describe, it, expect } from "vitest";
import { carsarrivePaymentAdapter } from "./carsarrive-payment";

describe("carsarrive-payment adapter — BARE amounts, and the row boundary", () => {
  // The real notice, flattened exactly as the pipeline hands it to the adapters. Note the row
  // amounts carry NO "$": the only "$" in the whole document is on the header total and the
  // Grand Total, which is why every $-anchored regex skipped 159 collected notices.
  const HEAD =
    "PAYMENT - J K X Logistics LLC\n" +
    "Please be advised CARSARRIVE has issued payment in the amount of $910.00 to your bank " +
    "account ending in *****4811 via direct deposit.\n" +
    "Load VIN Year/Make/Model Delivery Location Amount Confirmation # ";
  const ROWS =
    "22226609 1FM5K8GT2FGB38004 2015 FORD EXPLORER 4X4 V6 385.00 2000766086 " +
    "22240503 KL4MMBS25PB086110 2023 Buick Encore gx 525.00 2000766086 Grand Total $910.00";

  it("parses every row of a real multi-row notice, with BARE (no-$) amounts", () => {
    const rows = carsarrivePaymentAdapter.parse(HEAD + ROWS);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.claimedRef, r.amountCents])).toEqual([
      ["22226609", 38500],
      ["22240503", 52500],
    ]);
    expect(rows.every((r) => r.payerLabel === "CarsArrive")).toBe(true);
    // The notice states no per-load date — never invent one (C-5 discipline for dates).
    expect(rows.every((r) => r.evidenceDate === null)).toBe(true);
  });

  it("stamps the header total so the line-sum guard has a cross-foot witness", () => {
    const rows = carsarrivePaymentAdapter.parse(HEAD + ROWS);
    const stated = (rows[0].rawExtract as { statedTotalCents?: number }).statedTotalCents;
    expect(stated).toBe(91000);
    expect(rows.reduce((s, r) => s + (r.amountCents ?? 0), 0)).toBe(stated); // 385 + 525 = 910
  });

  it("the confirmation number is the PAYER's id and is never the match key", () => {
    const rows = carsarrivePaymentAdapter.parse(HEAD + ROWS);
    expect(rows.map((r) => r.claimedRef)).not.toContain("2000766086");
    expect((rows[0].rawExtract as { confirmationNumber?: string }).confirmationNumber).toBe("2000766086");
  });

  it("ROW-BOUNDARY REGRESSION: a blank Amount cell must NOT hand the next row's money to this load", () => {
    // MEASURED defect (gatekeep 2026-08-03): with only the lazy 80-char description bound, a
    // row whose Amount cell is blank ran its description through the confirmation number, the
    // next load number and the next VIN, and bound the NEXT row's amount — booking 22226609 at
    // $525.00, money that belongs to 22240503, and dropping 22240503 entirely. Descriptions are
    // short here precisely because that is the case the old bound failed on.
    const blankAmount =
      HEAD +
      "22226609 1FM5K8GT2FGB38004 2015 FORD 2000766086 " +
      "22240503 KL4MMBS25PB086110 2023 Buick 525.00 2000766086 Grand Total $910.00";
    const rows = carsarrivePaymentAdapter.parse(blankAmount);
    // The amount-less load must simply not appear. Silence is correct; a wrong amount is not.
    expect(rows.map((r) => r.claimedRef)).not.toContain("22226609");
    // And the row that DOES have an amount keeps its own money, attributed to itself.
    expect(rows).toEqual([
      expect.objectContaining({ claimedRef: "22240503", amountCents: 52500 }),
    ]);
  });

  it("DOCUMENT GATE: a bare load/VIN/amount table with no payment assertion yields nothing", () => {
    // The table head alone carries no payer and no payment token, and this adapter stamps a
    // hardcoded payerLabel — admitting on shape alone would publish any such table as a
    // CarsArrive PAYMENT, with no stated total for the line-sum guard to cross-foot against.
    const headOnly =
      "Load VIN Year/Make/Model Delivery Location Amount Confirmation # " +
      "22226609 1FM5K8GT2FGB38004 2015 FORD EXPLORER 4X4 V6 385.00 2000766086";
    expect(carsarrivePaymentAdapter.parse(headOnly)).toEqual([]);
    // With a printed total to cross-foot against, the same table IS admissible.
    expect(carsarrivePaymentAdapter.parse(headOnly + " Grand Total $385.00")).toHaveLength(1);
  });

  it("returns [] for empty/garbage input", () => {
    expect(carsarrivePaymentAdapter.parse("")).toEqual([]);
    expect(carsarrivePaymentAdapter.parse("Thanks for your business!")).toEqual([]);
  });
});
