import { describe, expect, it } from "vitest";
import {
  friendlyLabel,
  toStatementVM,
  type StatementSource,
} from "@/lib/tma/core/statement-vm";

function source(over: Partial<StatementSource> = {}): StatementSource {
  return {
    meta: {
      statementNumber: 42,
      workPeriodLabel: "Jul 13, 2026 – Jul 19, 2026",
      totalTrips: 3,
      totalMiles: 1_412,
      milesCoverageLabel: "3 of 3 loads carry miles",
    },
    moneySummary: {
      loadGrossCents: 412_500,
      earningCents: 288_750,
      recurringCents: 0,
      deductionsCents: 0,
      codCollectedCents: 0,
      netPayCents: 288_750,
      previousBalanceCents: 0,
      closingBalanceCents: 0,
      payoutCents: 288_750,
    },
    ...over,
  };
}

function groupTitles(vm: ReturnType<typeof toStatementVM>) {
  return vm.groups.map((group) => group.title);
}

describe("friendlyLabel", () => {
  it("translates internal vocabulary", () => {
    expect(friendlyLabel("cod-collected")).toBe("Cash you collected");
    expect(friendlyLabel("recurring")).toBe("Recurring deduction");
  });

  it("passes unknown labels through unchanged", () => {
    // Better a raw label than a mangled one — this text goes in front of a
    // driver checking their pay.
    expect(friendlyLabel("Trailer washout")).toBe("Trailer washout");
  });
});

describe("toStatementVM", () => {
  it("always shows earnings and a total", () => {
    expect(groupTitles(toStatementVM(source()))).toEqual(["Earnings", "Total"]);
  });

  it("takes payout from the server rather than recomputing it", () => {
    // A client-side reconstruction would quietly paper over a server/lines
    // disagreement; the driver must see the authoritative figure.
    const vm = toStatementVM(
      source({
        moneySummary: {
          ...source().moneySummary,
          payoutCents: 999_999,
        },
      })
    );
    expect(vm.payoutCents).toBe(999_999);
    const total = vm.groups.at(-1);
    expect(total?.rows.at(-1)).toMatchObject({ label: "Payout", amountCents: 999_999 });
  });

  it("omits empty groups instead of rendering bare headers", () => {
    const vm = toStatementVM(source());
    expect(groupTitles(vm)).not.toContain("Deductions");
    expect(groupTitles(vm)).not.toContain("Cash collected");
  });

  it("groups deductions with their own subtotal", () => {
    const vm = toStatementVM(
      source({
        deductions: [
          { label: "Fuel advance", amountCents: 12_000 },
          { label: "Trailer washout", amountCents: 6_000 },
        ],
        recurring: [{ label: "recurring", amountCents: 12_500 }],
        moneySummary: {
          ...source().moneySummary,
          deductionsCents: 18_000,
          recurringCents: 12_500,
        },
      })
    );
    const deductions = vm.groups.find((group) => group.title === "Deductions");
    expect(deductions?.rows.map((row) => row.label)).toEqual([
      "Fuel advance",
      "Trailer washout",
      "Recurring deduction",
    ]);
    expect(deductions?.subtotalCents).toBe(30_500);
  });

  it("falls back to summary figures when line detail is absent", () => {
    const vm = toStatementVM(
      source({
        moneySummary: { ...source().moneySummary, deductionsCents: 18_000, recurringCents: 2_000 },
      })
    );
    const deductions = vm.groups.find((group) => group.title === "Deductions");
    expect(deductions?.rows).toHaveLength(1);
    expect(deductions?.subtotalCents).toBe(20_000);
  });

  it("surfaces COD as its own group with the policy explained", () => {
    const vm = toStatementVM(
      source({
        moneySummary: {
          ...source().moneySummary,
          codCollectedCents: 45_000,
          codPolicyLabel: "Deducted from pay",
        },
      })
    );
    const cod = vm.groups.find((group) => group.title === "Cash collected");
    expect(cod?.subtotalCents).toBe(45_000);
    expect(cod?.rows[0].hint).toBe("Deducted from pay");
  });

  it("explains a carried balance only when one exists", () => {
    const flat = toStatementVM(source());
    expect(flat.hasCarryForward).toBe(false);
    expect(flat.groups.at(-1)?.rows.map((row) => row.label)).toEqual(["Net pay", "Payout"]);

    const carried = toStatementVM(
      source({
        moneySummary: {
          ...source().moneySummary,
          previousBalanceCents: -5_000,
          closingBalanceCents: -2_500,
        },
      })
    );
    expect(carried.hasCarryForward).toBe(true);
    expect(carried.groups.at(-1)?.rows.map((row) => row.label)).toEqual([
      "Net pay",
      "Brought forward",
      "Carried forward",
      "Payout",
    ]);
  });

  it("pluralises trips and formats miles", () => {
    expect(toStatementVM(source()).tripsLabel).toBe("3 trips");
    expect(
      toStatementVM(source({ meta: { ...source().meta, totalTrips: 1 } })).tripsLabel
    ).toBe("1 trip");
    expect(toStatementVM(source()).milesLabel).toBe("1,412 mi");
    expect(
      toStatementVM(source({ meta: { ...source().meta, totalMiles: null } })).milesLabel
    ).toBeNull();
  });

  it("keeps every amount in integer cents", () => {
    const vm = toStatementVM(
      source({
        deductions: [{ label: "Fuel", amountCents: 12_345 }],
        moneySummary: { ...source().moneySummary, deductionsCents: 12_345 },
      })
    );
    for (const group of vm.groups) {
      for (const row of group.rows) {
        expect(Number.isInteger(row.amountCents)).toBe(true);
      }
    }
  });

  it("marks the driver's share and the payout for emphasis", () => {
    const vm = toStatementVM(source());
    const earnings = vm.groups[0];
    expect(earnings.rows.find((row) => row.label === "Your share")?.emphasis).toBe(true);
    expect(vm.groups.at(-1)?.rows.at(-1)?.emphasis).toBe(true);
  });
});
