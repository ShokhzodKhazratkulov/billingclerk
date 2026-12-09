/**
 * Client-safe native settlement contract.
 *
 * This module projects the canonical StatementVM into the smaller shape the
 * native app needs. It never recomputes settlement money: every cents value is
 * copied from the server-owned statement view model.
 *
 * ZERO SERVER IMPORTS. Native code may import these types without pulling
 * Prisma, withOrg, storage, or other Node-only modules into the Expo bundle.
 */
import type { Cents } from "@/lib/money";
import type { StatementVM } from "@/lib/statement";

export const MOBILE_SETTLEMENT_STATUSES = ["Finalized", "Paid"] as const;

export type MobileSettlementStatus =
  (typeof MOBILE_SETTLEMENT_STATUSES)[number];

export interface MobileSettlementStatement {
  id: string;
  status: MobileSettlementStatus;
  meta: {
    statementNumber: number | null;
    payrollId: string | null;
    workPeriodLabel: string;
    totalTrips: number;
    totalMiles: number;
    milesCoverageLabel: string;
  };
  moneySummary: {
    carryAware: boolean;
    loadGrossCents: Cents;
    earningCents: Cents;
    recurringCents: Cents;
    deductionsCents: Cents;
    codCollectedCents: Cents;
    netPayCents: Cents;
    previousBalanceCents: Cents;
    closingBalanceCents: Cents;
    payoutCents: Cents;
  };
  trips: Array<{
    loadId: string;
    loadNumber: string | null;
    origin: string;
    destination: string;
    pickupDate: string | null;
    deliveryDate: string | null;
    netCents: Cents;
  }>;
  tripRows: Array<{
    tripId: string;
    tripNumber: string;
    completedAt: string;
    grossCents: Cents;
    driverEarningCents: Cents;
    contributionCents: Cents;
    payBasisLabel: string;
    pickupCount: number;
    deliveryCount: number;
    brokerCount: number;
    loads: Array<{
      loadId: string;
      loadNumber: string | null;
      customerName: string;
    }>;
  }>;
  deductions: Array<{
    label: string;
    thisStatementCents: Cents;
    typeLabel: string | null;
    date: string | null;
    splitLabel: string | null;
  }>;
  recurring: Array<{
    label: string;
    appliedAmountCents: Cents;
    waived: boolean;
    waivedReason: string | null;
    decompositionLabel: string;
  }>;
  codCollected: Array<{
    loadId: string;
    loadNumber: string | null;
    deliveryDate: string | null;
    amountCents: Cents;
    policyLabel: string;
  }>;
  codPolicyLabel: string;
}

export function toMobileSettlementStatement(input: {
  id: string;
  status: MobileSettlementStatus;
  statement: StatementVM;
}): MobileSettlementStatement {
  const { id, status, statement } = input;
  return {
    id,
    status,
    meta: {
      statementNumber: statement.meta.statementNumber,
      payrollId: statement.meta.payrollId,
      workPeriodLabel: statement.meta.workPeriodLabel,
      totalTrips: statement.meta.totalTrips,
      totalMiles: statement.meta.totalMiles,
      milesCoverageLabel: statement.meta.milesCoverageLabel,
    },
    // Wave D added otherEarningsCents to the web VM; the mobile contract is
    // frozen (AGENTS.md: mobile work deferred), so the projection stays
    // byte-identical — netPayCents already includes every earning.
    moneySummary: (({ otherEarningsCents: _omitted, ...rest }) => { void _omitted; return rest; })(statement.moneySummary),
    trips: statement.trips.map((trip) => ({
      loadId: trip.loadId,
      loadNumber: trip.loadNumber,
      origin: trip.origin,
      destination: trip.destination,
      pickupDate: trip.pickupDate,
      deliveryDate: trip.deliveryDate,
      netCents: trip.netCents,
    })),
    tripRows: statement.tripRows.map((trip) => ({
      tripId: trip.tripId,
      tripNumber: trip.tripNumber,
      completedAt: trip.completedAt,
      grossCents: trip.grossCents,
      driverEarningCents: trip.driverEarningCents,
      contributionCents: trip.contributionCents,
      payBasisLabel: trip.payBasisLabel,
      pickupCount: trip.pickupCount,
      deliveryCount: trip.deliveryCount,
      brokerCount: trip.brokerCount,
      loads: trip.loads.map((load) => ({ ...load })),
    })),
    deductions: statement.deductions.map((deduction) => ({
      label: deduction.label,
      thisStatementCents: deduction.thisStatementCents,
      typeLabel: deduction.typeLabel,
      date: deduction.date,
      splitLabel: deduction.splitLabel,
    })),
    recurring: statement.recurring.map((line) => ({
      label: line.label,
      appliedAmountCents: line.appliedAmountCents,
      waived: line.waived,
      waivedReason: line.waivedReason,
      decompositionLabel: line.decompositionLabel,
    })),
    codCollected: statement.codCollected.map((line) => ({
      loadId: line.loadId,
      loadNumber: line.loadNumber,
      deliveryDate: line.deliveryDate,
      amountCents: line.amountCents,
      policyLabel: line.policyLabel,
    })),
    codPolicyLabel: statement.codPolicyLabel,
  };
}
