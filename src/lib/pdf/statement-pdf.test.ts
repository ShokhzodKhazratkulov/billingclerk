import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { renderStatementPdf } from "./statement-pdf";
import type { StatementVM } from "@/lib/statement";

const LOGO_DATA_URL = `data:image/png;base64,${readFileSync(
  resolve(process.cwd(), "public/frames/sedan-front.png")
).toString("base64")}`;

/**
 * A type-complete minimal StatementVM — money is integer cents throughout, dates
 * are "YYYY-MM-DD" strings, exactly as buildStatementViewModel emits (its payout
 * is the computePayable truth; the renderer re-derives nothing). Covers a trip
 * row, a plan-backed deduction, and a recurring charge so every table paints.
 */
const VM: StatementVM = {
  header: {
    driver: {
      name: "Jordan Fleet",
      address: "22 Rig Ln, Amarillo, TX 79101",
      type: "Owner Operator",
      contractPercent: 88,
      unitNumber: "T-14",
    },
    company: {
      name: "Acme Logistics LLC",
      address: "100 Dispatch Rd, Chicago, IL 60601",
      phone: "(312) 555-0100",
      usDot: "1234567",
      mcNumber: "7654321",
      logoUrl: LOGO_DATA_URL,
    },
    ytd: { grossCents: 12500000, payoutCents: 11000000, netPayCents: 11000000 },
  },
  meta: {
    statementNumber: 23,
    payrollId: "2026-27",
    workPeriodLabel: "Jun 29, 2026 – Jul 5, 2026",
    totalTrips: 1,
    totalVehicles: 1,
    totalMiles: 925,
    milesCoverageLabel: "1 of 1 loads carry miles",
  },
  moneySummary: {
    carryAware: true,
    loadGrossCents: 250000,
    earningCents: 250000,
    recurringCents: 15000,
    deductionsCents: 50000,
    codCollectedCents: 30000,
    otherEarningsCents: 0,
    netPayCents: 155000,
    previousBalanceCents: 0,
    closingBalanceCents: 0,
    payoutCents: 155000,
  },
  trips: [
    {
      loadId: "load_1",
      loadNumber: "42",
      origin: "Chicago, IL",
      destination: "Dallas, TX",
      pickupDate: "2026-06-29",
      deliveryDate: "2026-07-01",
      miles: 925,
      grossCents: 250000,
      ratePerMileCents: 270,
      contractPercent: 88,
      netCents: 250000,
      vehicles: [
        {
          position: 1,
          identityLabel: "2021 Ford F-150 · VIN 1FTFW1E50MFA00001 · Lot D-17",
        },
      ],
    },
  ],
  tripRows: [{
    tripId: "trip_1",
    tripNumber: "T-2041",
    completedAt: "2026-07-05T18:00:00.000Z",
    grossCents: 250_625,
    driverEarningCents: 70_175,
    contributionCents: 180_450,
    payBasisLabel: "28% of Trip gross",
    vehicleCount: 8,
    pickupCount: 6,
    deliveryCount: 5,
    brokerCount: 3,
    loads: [
      { loadId: "load_2", loadNumber: "L-1001", customerName: "ACV" },
      { loadId: "load_3", loadNumber: "L-1002", customerName: "Manheim" },
    ],
  }],
  deductions: [
    {
      label: "Truck lease (installment 3/12)",
      totalCents: 600000,
      thisStatementCents: 50000,
      remainingCents: 450000,
      typeLabel: "Plan",
      date: "2026-06-29T12:00:00.000Z",
      splitLabel: "Split/12",
    },
  ],
  recurring: [{
    label: "ELD subscription",
    amountCents: 15000,
    appliedAmountCents: 15000,
    waived: false,
    waivedReason: null,
    categoryLabel: "ELD",
    operationDays: 7,
    flatCents: 5000,
    perMileCents: 10,
    loadedMiles: 1000,
    mileageCents: 10000,
    decompositionLabel: "Base $50.00 + 1,000 mi × $0.10/mi ($100.00)",
  }],
  codCollected: [{
    loadId: "load_1",
    loadNumber: "42",
    deliveryDate: "2026-07-01",
    paymentMethod: "COD",
    amountCents: 30000,
    proposedAmountCents: 30000,
    policy: "companyShare",
    policyLabel: "Company share",
  }],
  otherEarnings: [],
  codPolicyLabel: "Company share",
};

describe("renderStatementPdf", () => {
  it("renders a non-empty PDF buffer starting with the %PDF magic bytes", async () => {
    const buf = await renderStatementPdf(VM);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(0);
    expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("renders with no trips, deductions, or recurring rows", async () => {
    const empty: StatementVM = {
      ...VM,
      meta: { ...VM.meta, statementNumber: null, payrollId: null, totalTrips: 0, totalVehicles: 0, totalMiles: 0 },
      moneySummary: {
        carryAware: true,
        loadGrossCents: 0,
        earningCents: 0,
        recurringCents: 0,
        deductionsCents: 0,
        codCollectedCents: 0,
        otherEarningsCents: 0,
        netPayCents: 0,
        previousBalanceCents: -5000,
        closingBalanceCents: -5000,
        payoutCents: 0,
      },
      trips: [],
      tripRows: [],
      deductions: [],
      recurring: [],
      codCollected: [],
      otherEarnings: [],
      codPolicyLabel: "Off",
    };
    const buf = await renderStatementPdf(empty);
    expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(0);
  });
});
