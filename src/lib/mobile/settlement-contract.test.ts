import { describe, expect, it } from "vitest";
import type { StatementVM } from "@/lib/statement";
import { toMobileSettlementStatement } from "./settlement-contract";

function statementFixture(): StatementVM {
  return {
    header: {
      driver: {
        name: "Driver",
        address: null,
        type: "Company",
        contractPercent: 70,
        unitNumber: null,
      },
      company: {
        name: "Carrier",
        address: null,
        phone: null,
        usDot: null,
        mcNumber: null,
        logoUrl: null,
      },
      ytd: {
        grossCents: 900_000,
        payoutCents: 500_000,
        netPayCents: 510_000,
      },
    },
    meta: {
      statementNumber: 12,
      payrollId: "2026-30",
      workPeriodLabel: "Jul 20, 2026 – Jul 26, 2026",
      totalTrips: 1,
      totalVehicles: 1,
      totalMiles: 325,
      milesCoverageLabel: "1 of 1 loads carries miles",
    },
    moneySummary: {
      carryAware: true,
      loadGrossCents: 100_000,
      earningCents: 70_000,
      recurringCents: 2_500,
      deductionsCents: 5_000,
      codCollectedCents: 10_000,
      otherEarningsCents: 0,
      netPayCents: 52_500,
      previousBalanceCents: -7_500,
      closingBalanceCents: 0,
      // Deliberately differs from a naive client-side sum. The projection must
      // preserve the canonical statement payout instead of reconstructing it.
      payoutCents: 41_111,
    },
    trips: [
      {
        loadId: "load-1",
        loadNumber: "BC-101",
        origin: "Allentown, PA",
        destination: "Richmond, VA",
        pickupDate: "2026-07-20T00:00:00.000Z",
        deliveryDate: "2026-07-21T00:00:00.000Z",
        miles: 325,
        grossCents: 100_000,
        ratePerMileCents: 308,
        contractPercent: 70,
        netCents: 70_000,
        vehicles: [{ position: 1, identityLabel: "2024 BMW X5" }],
      },
    ],
    tripRows: [{
      tripId: "trip-1",
      tripNumber: "T-2041",
      completedAt: "2026-07-26T18:00:00.000Z",
      grossCents: 250_625,
      driverEarningCents: 70_175,
      contributionCents: 180_450,
      payBasisLabel: "28% of Trip gross",
      vehicleCount: 8,
      pickupCount: 6,
      deliveryCount: 5,
      brokerCount: 3,
      loads: [{ loadId: "load-2", loadNumber: "L-1001", customerName: "ACV" }],
    }],
    deductions: [
      {
        label: "Damage advance",
        totalCents: 20_000,
        thisStatementCents: 5_000,
        remainingCents: 15_000,
        typeLabel: "Advance",
        date: "2026-07-22T00:00:00.000Z",
        splitLabel: "Split/4",
      },
    ],
    recurring: [
      {
        label: "ELD",
        amountCents: 2_500,
        appliedAmountCents: 2_500,
        waived: false,
        waivedReason: null,
        categoryLabel: "Equipment",
        operationDays: 7,
        flatCents: 2_500,
        perMileCents: 0,
        loadedMiles: 325,
        mileageCents: 0,
        decompositionLabel: "$25.00 flat",
      },
    ],
    codCollected: [
      {
        loadId: "load-1",
        loadNumber: "BC-101",
        deliveryDate: "2026-07-21T00:00:00.000Z",
        paymentMethod: "COD",
        amountCents: 10_000,
        proposedAmountCents: 10_000,
        policy: "companyShare",
        policyLabel: "Company share",
      },
    ],
    otherEarnings: [],
    codPolicyLabel: "Company share",
  };
}

describe("toMobileSettlementStatement", () => {
  it("projects detailed statement rows without exposing document-only identity", () => {
    const projected = toMobileSettlementStatement({
      id: "settlement-1",
      status: "Paid",
      statement: statementFixture(),
    });

    expect(projected).toMatchObject({
      id: "settlement-1",
      status: "Paid",
      meta: {
        statementNumber: 12,
        totalTrips: 1,
      },
      trips: [{ loadId: "load-1", netCents: 70_000 }],
      tripRows: [{ tripId: "trip-1", payBasisLabel: "28% of Trip gross" }],
      deductions: [{ label: "Damage advance", thisStatementCents: 5_000 }],
      recurring: [{ label: "ELD", appliedAmountCents: 2_500 }],
      codCollected: [{ loadId: "load-1", amountCents: 10_000 }],
    });
    expect(projected).not.toHaveProperty("header");
  });

  it("copies the authoritative payout instead of rebuilding money from rows", () => {
    const projected = toMobileSettlementStatement({
      id: "settlement-1",
      status: "Finalized",
      statement: statementFixture(),
    });

    expect(projected.moneySummary.payoutCents).toBe(41_111);
    for (const amount of Object.entries(projected.moneySummary)
      .filter(([key]) => key.endsWith("Cents"))
      .map(([, value]) => value)) {
      expect(Number.isInteger(amount)).toBe(true);
    }
  });
});
