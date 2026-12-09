import { describe, it, expect } from "vitest";
import { vi } from "vitest";

// statement.ts imports settlement.ts which imports ./db — stub it so the suite
// stays DB-free (node env, no prisma).
vi.mock("@/lib/db", () => ({ default: {} }));

import {
  splitInstallments,
  nextDrawCents,
  recurringChargeCents,
  payrollIdFor,
  ytdTotals,
  buildStatementViewModel,
  type BuildStatementInput,
  type YtdStatement,
} from "./statement";
import { computePayable, type DraftLine } from "./settlement";

// ─── 1. splitInstallments ────────────────────────────────────────────────────

describe("splitInstallments", () => {
  it("splits half-up with the last installment absorbing the remainder", () => {
    expect(splitInstallments(83334, 2)).toEqual([41667, 41667]);
    expect(splitInstallments(100, 3)).toEqual([33, 33, 34]);
  });
  it("INVARIANT: for a grid of totals × installments, the sum equals the total", () => {
    for (let total = 0; total <= 3000; total += 11) {
      for (let n = 1; n <= 12; n++) {
        const parts = splitInstallments(total, n);
        expect(parts.length).toBe(n);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      }
    }
  });
});

// ─── 2. nextDrawCents ────────────────────────────────────────────────────────

/** A fresh DrawPlan whose per-installment mirrors what the API stores at plan
 *  creation (splitCents first part). */
function freshPlan(total: number, installments: number, appliedCents = 0) {
  return {
    totalAmountCents: total,
    perInstallmentCents: splitInstallments(total, installments)[0],
    appliedCents,
    installments,
  };
}

describe("nextDrawCents", () => {
  it("draws a full per-installment amount when plenty remains", () => {
    expect(nextDrawCents(freshPlan(100000, 4))).toBe(25000);
    expect(nextDrawCents(freshPlan(100000, 4, 50000))).toBe(25000);
  });
  it("caps the FINAL partial installment at the remaining balance", () => {
    // remaining = 10000 on the last of 4 draws → only 10000 left to draw
    expect(nextDrawCents(freshPlan(100000, 4, 90000))).toBe(10000);
  });
  it("returns 0 when the plan is fully satisfied", () => {
    expect(nextDrawCents(freshPlan(100000, 4, 100000))).toBe(0);
  });
  it("returns 0 (never negative) when over-applied", () => {
    expect(nextDrawCents(freshPlan(100000, 4, 120000))).toBe(0);
  });
  it("last draw absorbs a rounded-UP remainder", () => {
    // total 100, 3 installments: after draws of 33 + 34, remaining 33 closes it.
    expect(nextDrawCents(freshPlan(100, 3, 66))).toBe(34);
  });

  it("REGRESSION S1: a rounded-UP per-installment must NOT collapse the schedule", () => {
    // splitCents(1001, 2) = [501, 500] → per stored as 501. The old
    // remaining<2×per test fired on the FIRST draw and withheld all 1001 in
    // one statement. Correct: 501 now, 500 next.
    expect(nextDrawCents(freshPlan(1001, 2))).toBe(501);
    expect(nextDrawCents(freshPlan(1001, 2, 501))).toBe(500);
    // splitCents(998, 3) = [333, 333, 332]
    expect(nextDrawCents(freshPlan(998, 3))).toBe(333);
    expect(nextDrawCents(freshPlan(998, 3, 333))).toBe(333);
    expect(nextDrawCents(freshPlan(998, 3, 666))).toBe(332);
  });

  it("self-heals an off-schedule appliedCents (mid-sequence void)", () => {
    // 1001/2: both draws (501+500) finalized, then the FIRST statement voided
    // → appliedCents 500, off the uniform schedule. One more draw of 501 must
    // close the plan exactly — never a penny leak, never overshoot.
    expect(nextDrawCents(freshPlan(1001, 2, 500))).toBe(501);
  });

  it("INVARIANT: a fresh plan closes to the cent in EXACTLY `installments` draws", () => {
    for (const [total, installments] of [
      [100, 3],
      [83334, 2],
      [100000, 7],
      [999_999, 11],
      [1001, 2],   // round-UP per (the S1 shape)
      [998, 3],    // round-UP per, 3-way
      [7, 4],
      [5, 3],
      [1, 1],
    ] as const) {
      let applied = 0;
      let draws = 0;
      while (applied < total && draws <= installments + 2) {
        const draw = nextDrawCents(freshPlan(total, installments, applied));
        expect(draw).toBeGreaterThan(0);
        applied += draw;
        draws++;
      }
      expect(applied).toBe(total);
      // Schedule preserved: exactly `installments` draws, no collapse, no extra.
      expect(draws).toBe(installments);
      expect(nextDrawCents(freshPlan(total, installments, total))).toBe(0);
    }
  });
});

// ─── 3. recurringChargeCents ─────────────────────────────────────────────────

describe("recurringChargeCents", () => {
  it("flat only when there is no per-mile component", () => {
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 0 }, 1200)).toBe(5000);
  });
  it("flat only when miles are 0 or null", () => {
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 15 }, 0)).toBe(5000);
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 15 }, null)).toBe(5000);
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 15 }, undefined)).toBe(5000);
  });
  it("flat + perMile × miles (integer miles)", () => {
    // 5000 flat + 15c/mi × 1000 = 5000 + 15000 = 20000
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 15 }, 1000)).toBe(20000);
  });
  it("rounds a fractional-mile product half-up via money.ts", () => {
    // 15c × 100.5 = 1507.5 → 1508; + 0 flat
    expect(recurringChargeCents({ flatCents: 0, perMileCents: 15 }, 100.5)).toBe(1508);
    // 3c × 33.5 = 100.5 → 101
    expect(recurringChargeCents({ flatCents: 0, perMileCents: 3 }, 33.5)).toBe(101);
  });
  it("ignores negative/garbage miles (treats as 0)", () => {
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 15 }, -10)).toBe(5000);
    expect(recurringChargeCents({ flatCents: 5000, perMileCents: 15 }, NaN)).toBe(5000);
  });
});

// ─── 4. payrollIdFor (ISO-8601 year-week) ────────────────────────────────────

describe("payrollIdFor", () => {
  it("returns ISO year-week padded to 2 digits", () => {
    // 2026-06-04 is a Thursday in ISO week 23.
    expect(payrollIdFor("2026-06-04")).toBe("2026-23");
    // Early-year week is zero-padded.
    expect(payrollIdFor("2026-01-05")).toBe("2026-02"); // Mon of week 2
  });
  it("year boundary: late Dec belongs to next year's week 01 (Thursday rule)", () => {
    // 2025-12-29 (Mon) … its Thursday is 2026-01-01 → ISO 2026-W01.
    expect(payrollIdFor("2025-12-29")).toBe("2026-01");
    expect(payrollIdFor("2025-12-31")).toBe("2026-01");
  });
  it("year boundary: early Jan can belong to the prior year's last week", () => {
    // 2027-01-01 (Fri) … its Thursday is 2026-12-31 → ISO 2026-W53.
    expect(payrollIdFor("2027-01-01")).toBe("2026-53");
    // 2027-01-03 (Sun) still in 2026-W53.
    expect(payrollIdFor("2027-01-03")).toBe("2026-53");
    // 2027-01-04 (Mon) starts 2027-W01.
    expect(payrollIdFor("2027-01-04")).toBe("2027-01");
  });
  it("uses UTC (a date-only string at midnight UTC does not drift)", () => {
    expect(payrollIdFor("2026-01-01")).toBe("2026-01"); // Thu 2026-01-01 → W01
  });
  it("throws on an invalid date", () => {
    expect(() => payrollIdFor("not-a-date")).toThrow();
  });
});

// ─── 5. ytdTotals ────────────────────────────────────────────────────────────

describe("ytdTotals", () => {
  const stmts: YtdStatement[] = [
    { periodEnd: "2026-01-10", status: "Paid", grossCents: 100000, payoutCents: 70000, netPayCents: 68000 },
    { periodEnd: "2026-02-10", status: "Finalized", grossCents: 200000, payoutCents: 150000, netPayCents: 149000 },
    { periodEnd: "2026-03-10", status: "Draft", grossCents: 500000, payoutCents: 400000, netPayCents: 400000 }, // excluded
    { periodEnd: "2026-04-10", status: "Voided", grossCents: 999999, payoutCents: 999999, netPayCents: 999999 }, // excluded
    { periodEnd: "2025-12-31", status: "Paid", grossCents: 300000, payoutCents: 200000, netPayCents: 199000 }, // wrong year
  ];
  it("counts only Finalized + Paid in the target UTC year", () => {
    expect(ytdTotals(stmts, 2026)).toEqual({ grossCents: 300000, payoutCents: 220000, netPayCents: 217000 });
  });
  it("never counts Draft or Voided", () => {
    const only = ytdTotals(
      [{ periodEnd: "2026-05-01", status: "Draft", grossCents: 1, payoutCents: 1, netPayCents: 1 }],
      2026
    );
    expect(only).toEqual({ grossCents: 0, payoutCents: 0, netPayCents: 0 });
  });
  it("filters by periodEnd UTC year exactly", () => {
    expect(ytdTotals(stmts, 2025)).toEqual({ grossCents: 300000, payoutCents: 200000, netPayCents: 199000 });
  });
  it("empty input yields zeros", () => {
    expect(ytdTotals([], 2026)).toEqual({ grossCents: 0, payoutCents: 0, netPayCents: 0 });
  });
});

// ─── 6. buildStatementViewModel ──────────────────────────────────────────────

function baseInput(overrides: Partial<BuildStatementInput> = {}): BuildStatementInput {
  return {
    driver: { name: "Jane Hauler", address: "1 Road St", type: "Owner Operator", marginPercent: 10, unitNumber: "T-42" },
    company: {
      name: "Acme Carriers",
      address: "9 Depot Ave",
      phone: "555-0100",
      usDot: "1234567",
      mcNumber: "7654321",
      logoUrl: null,
    },
    statementNumber: 7,
    payrollId: "2026-23",
    periodStart: "2026-06-01",
    periodEnd: "2026-06-07",
    loads: [
      {
        loadId: "l1", loadNumber: "4412", origin: "LA", destination: "PHX",
        pickupDate: "2026-06-01", deliveryDate: "2026-06-02", distanceMiles: 400,
        grossCents: 100000, netCents: 90000,
        vehicles: [
          { position: 1, vehicleInfo: "2022 Honda Accord", rawVin: "1HGCV1F34NA000001", vehicleLotNumber: "LOT-9" },
          { position: 2, vehicleInfo: null, rawVin: null, vehicleLotNumber: null },
        ],
      },
      {
        loadId: "l2", loadNumber: "4413", origin: "PHX", destination: "DEN",
        pickupDate: "2026-06-03", deliveryDate: "2026-06-05", distanceMiles: null,
        grossCents: 50000, netCents: 45000, vehicles: [],
      },
    ],
    tripRows: [],
    deductions: [
      {
        label: "Penalty", thisStatementCents: 41667, date: "2026-06-01T12:00:00.000Z",
        plan: { totalAmountCents: 83334, appliedCents: 41667, installments: 2 },
      },
      { label: "Uniform", thisStatementCents: 5000, date: "2026-06-01T12:00:00.000Z" },
    ],
    recurring: [
      { label: "Admin Fee", amountCents: 2500, category: "Admin", flatCents: 2500, perMileCents: 0, loadedMiles: 400 },
      { label: "ELD", amountCents: 1500, category: "ELD", flatCents: 300, perMileCents: 3, loadedMiles: 400 },
    ],
    codCollected: [],
    codPolicyLabel: "Off",
    ytd: { grossCents: 1000000, payoutCents: 720000, netPayCents: 710000 },
    ...overrides,
  };
}

describe("buildStatementViewModel", () => {
  it("derives direct-load contractPercent as 100 − marginPercent", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.header.driver.contractPercent).toBe(90);
    expect(vm.trips.every((t) => t.contractPercent === 90)).toBe(true);
  });

  it("computes $/mi via money.ts division, null when a load has no miles", () => {
    const vm = buildStatementViewModel(baseInput());
    // FULL gross 100000c / 400mi = 250 c/mi ($/mi is a broker-rate metric)
    expect(vm.trips[0].ratePerMileCents).toBe(250);
    expect(vm.trips[1].ratePerMileCents).toBeNull();
    expect(vm.trips[1].miles).toBeNull();
  });

  it("rounds $/mi half-up", () => {
    const vm = buildStatementViewModel(
      baseInput({ loads: [{ loadId: "l1", loadNumber: "1", origin: "A", destination: "B", pickupDate: null, deliveryDate: null, distanceMiles: 3, grossCents: 100, netCents: 90, vehicles: [] }] })
    );
    // 100 / 3 = 33.33 → 33
    expect(vm.trips[0].ratePerMileCents).toBe(33);
  });

  it("totalMiles sums direct-load miles without miscounting direct loads as Trips", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.meta.totalMiles).toBe(400);
    expect(vm.meta.milesCoverageLabel).toBe("1 of 2 direct loads carry mileage");
    expect(vm.meta.totalTrips).toBe(0);
  });

  it("assembles full per-load Vehicle identity once and counts placeholder rows", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.meta.totalVehicles).toBe(2);
    expect(vm.trips[0].vehicles).toEqual([
      { position: 1, identityLabel: "2022 Honda Accord · VIN 1HGCV1F34NA000001 · Lot LOT-9" },
      { position: 2, identityLabel: "Vehicle 2 · details pending" },
    ]);
    expect(vm.trips[1].vehicles).toEqual([]);
  });

  it("moneySummary: tripGross sums FULL load gross; earning sums driver-share lines", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.moneySummary.loadGrossCents).toBe(150000); // 100000 + 50000 (full gross)
    expect(vm.moneySummary.earningCents).toBe(135000); // 90000 + 45000 (driver share)
    expect(vm.moneySummary.recurringCents).toBe(4000); // 2500 + 1500
    expect(vm.moneySummary.deductionsCents).toBe(46667); // 41667 + 5000
  });

  it("adds real Trip gross and earning from frozen tripRows", () => {
    const vm = buildStatementViewModel(baseInput({
      tripRows: [{
        tripId: "trip-1",
        tripNumber: "T-2041",
        completedAt: "2026-06-06T18:00:00.000Z",
        grossCents: 250_625,
        driverEarningCents: 70_175,
        contributionCents: 180_450,
        payBasisLabel: "28% of Trip gross",
        vehicleCount: 8,
        pickupCount: 6,
        deliveryCount: 5,
        brokerCount: 3,
        loads: [
          { loadId: "l3", loadNumber: "L-1001", customerName: "ACV" },
          { loadId: "l4", loadNumber: "L-1002", customerName: "Manheim" },
        ],
      }],
    }));

    expect(vm.meta.totalTrips).toBe(1);
    expect(vm.meta.totalVehicles).toBe(10);
    expect(vm.moneySummary.loadGrossCents).toBe(400_625);
    expect(vm.moneySummary.earningCents).toBe(205_175);
    expect(vm.tripRows[0]).toMatchObject({
      tripNumber: "T-2041",
      payBasisLabel: "28% of Trip gross",
      driverEarningCents: 70_175,
    });
  });

  it("payout NEVER disagrees with settlement.computePayable over the same lines", () => {
    const input = baseInput();
    const vm = buildStatementViewModel(input);
    const lines: DraftLine[] = [
      ...input.loads.map<DraftLine>((l) => ({ kind: "load", loadId: l.loadId, label: "L", amountCents: l.netCents })),
      ...input.tripRows.map<DraftLine>((trip) => ({ kind: "trip", loadId: null, label: "T", amountCents: trip.driverEarningCents })),
      ...input.recurring.map<DraftLine>((r) => ({ kind: "deduction", loadId: null, label: r.label, amountCents: r.amountCents })),
      ...input.deductions.map<DraftLine>((d) => ({ kind: "deduction", loadId: null, label: d.label, amountCents: d.thisStatementCents })),
    ];
    const payable = computePayable(lines);
    expect(vm.moneySummary.payoutCents).toBe(payable);
    // and it reconciles by hand: 135000 − 4000 − 46667 = 84333
    expect(vm.moneySummary.payoutCents).toBe(84333);
  });

  it("payout can be negative (carry-forward, not clamped)", () => {
    const vm = buildStatementViewModel(
      baseInput({
        loads: [{ loadId: "l1", loadNumber: "1", origin: "A", destination: "B", pickupDate: null, deliveryDate: null, distanceMiles: null, grossCents: 10000, netCents: 10000, vehicles: [] }],
        deductions: [{ label: "Big advance recovery", thisStatementCents: 50000, date: null }],
        recurring: [],
      })
    );
    expect(vm.moneySummary.payoutCents).toBe(-40000);
    expect(vm.moneySummary.carryAware).toBe(false);
    expect(vm.moneySummary.closingBalanceCents).toBe(0);
  });

  it("applies the frozen carry-forward ledger to cash payout without changing net pay", () => {
    const vm = buildStatementViewModel(baseInput({
      ledger: {
        openingBalanceCents: -50_00,
        payoutCents: 79_333,
        closingBalanceCents: 0,
      },
    }));
    expect(vm.moneySummary.netPayCents).toBe(84_333);
    expect(vm.moneySummary.carryAware).toBe(true);
    expect(vm.moneySummary.previousBalanceCents).toBe(-50_00);
    expect(vm.moneySummary.payoutCents).toBe(79_333);
    expect(vm.moneySummary.closingBalanceCents).toBe(0);
  });

  it("renders a waived recurring line at $0 and excludes it from net pay", () => {
    const input = baseInput({
      recurring: [{
        label: "ELD",
        amountCents: 40_00,
        category: "Equipment",
        flatCents: 40_00,
        perMileCents: 0,
        loadedMiles: 0,
        waived: true,
        waivedReason: "Truck in shop",
      }],
      deductions: [],
    });
    const vm = buildStatementViewModel(input);
    expect(vm.recurring[0]).toMatchObject({
      amountCents: 40_00,
      appliedAmountCents: 0,
      waived: true,
      waivedReason: "Truck in shop",
    });
    expect(vm.moneySummary.recurringCents).toBe(0);
    expect(vm.moneySummary.netPayCents).toBe(135_000);
  });

  it("deduction rows: plan-backed carry remaining; ad-hoc retain their line total", () => {
    const vm = buildStatementViewModel(baseInput());
    const penalty = vm.deductions[0];
    expect(penalty.totalCents).toBe(83334);
    expect(penalty.thisStatementCents).toBe(41667);
    expect(penalty.remainingCents).toBe(41667); // 83334 − 41667 applied (incl. this)
    expect(penalty.typeLabel).toBe("Plan");
    expect(penalty.splitLabel).toBe("Split/2");
    expect(penalty.date).toBe("2026-06-01T12:00:00.000Z");
    const uniform = vm.deductions[1];
    expect(uniform.totalCents).toBe(5000);
    expect(uniform.remainingCents).toBeNull();
  });

  it("remaining balance floors at 0, never negative", () => {
    const vm = buildStatementViewModel(
      baseInput({
        deductions: [{ label: "Final draw", thisStatementCents: 100, date: null, plan: { totalAmountCents: 100, appliedCents: 100, installments: 1 } }],
      })
    );
    expect(vm.deductions[0].remainingCents).toBe(0);
  });

  it("builds recurring category/days/decomposition without changing the snapshot amount", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.recurring[0]).toMatchObject({
      categoryLabel: "Admin",
      operationDays: 7,
      decompositionLabel: "Base $25.00",
      amountCents: 2500,
    });
    expect(vm.recurring[1]).toMatchObject({
      categoryLabel: "ELD",
      operationDays: 7,
      mileageCents: 1200,
      decompositionLabel: "Base $3.00 + 400 mi × $0.03/mi ($12.00)",
      amountCents: 1500,
    });
  });

  it("YTD block carries gross, cash payout, and earned net pay independently", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.header.ytd.grossCents).toBe(1000000);
    expect(vm.header.ytd.payoutCents).toBe(720000);
    expect(vm.header.ytd.netPayCents).toBe(710000);
  });

  it("subtracts COD-collected lines exactly once and exposes the separate section total", () => {
    const vm = buildStatementViewModel(baseInput({
      codCollected: [{
        loadId: "l1",
        loadNumber: "4412",
        deliveryDate: "2026-06-02",
        paymentMethod: "COD",
        amountCents: 30_000,
        proposedAmountCents: 30_000,
        policy: "companyShare",
        policyLabel: "Company share",
      }],
      codPolicyLabel: "Company share",
    }));
    expect(vm.moneySummary.codCollectedCents).toBe(30_000);
    expect(vm.moneySummary.payoutCents).toBe(54_333);
    expect(vm.codCollected[0]).toMatchObject({ loadId: "l1", policy: "companyShare" });
    expect(vm.codPolicyLabel).toBe("Company share");
  });

  it("work-period label is a formatted UTC date range", () => {
    const vm = buildStatementViewModel(baseInput());
    expect(vm.meta.workPeriodLabel).toContain("–");
    expect(vm.meta.workPeriodLabel).toContain("2026");
    expect(vm.meta.statementNumber).toBe(7);
    expect(vm.meta.payrollId).toBe("2026-23");
  });

  it("handles an empty statement (no loads/deductions/recurring)", () => {
    const vm = buildStatementViewModel(baseInput({ loads: [], deductions: [], recurring: [] }));
    expect(vm.trips).toEqual([]);
    expect(vm.tripRows).toEqual([]);
    expect(vm.meta.totalMiles).toBe(0);
    expect(vm.meta.milesCoverageLabel).toBe("No direct-load mileage on this statement");
    expect(vm.moneySummary.payoutCents).toBe(0);
  });
});
