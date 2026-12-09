/**
 * Phase S — statement engine (pure logic). The single source of truth for the
 * driver settlement STATEMENT DOCUMENT SHAPE that both the on-screen view and
 * the PDF consume. Money is integer CENTS throughout, and every cents formula
 * routes through money.ts (roundCents / settleCarryForward) — this module never
 * hand-divides a total. Settlement assembly logic (computePayable, grossPay,
 * loadLinesFromPay, …) lives in settlement.ts; the amortization /
 * recurring-charge / payroll-id / YTD primitives live in statement-primitives.ts
 * (split out in PR 0-C and re-exported below, so this module's public surface is
 * unchanged). The payable is deferred to settlement.computePayable so the VM
 * totals can NEVER disagree with the payable the API persists.
 *
 * No React, no Prisma — pure data in, pure data out, exhaustively tested.
 */
import type { SettlementLineKind } from "./settlement-kinds";
import type { Cents } from "./money";
import { formatUSD, MoneyError, roundCents, settleCarryForward } from "./money";
import { computePayable, grossPay, type DraftLine } from "./settlement";
import { dayNumberUTC, formatDateUTC } from "./date-utils";
import type { YtdTotals } from "./statement-primitives";
import type { StatementTripInput, StatementTripRow } from "./statement-trip";

export type {
  StatementTripInput,
  StatementTripLoadInput,
  StatementTripRow,
} from "./statement-trip";

// ─── 0. Primitives, re-exported ──────────────────────────────────────────────
// Moved to statement-primitives.ts in PR 0-C. Re-exported so every existing
// `@/lib/statement` import keeps resolving — the split is a file move, not an
// API change.
export {
  splitInstallments,
  nextDrawCents,
  recurringChargeCents,
  payrollIdFor,
  ytdTotals,
} from "./statement-primitives";
export type {
  DrawPlan,
  RecurringCharge,
  YtdStatement,
  YtdTotals,
} from "./statement-primitives";

// ─── 6. Statement view model ─────────────────────────────────────────────────

export type DriverType = string;

/** A load feeding a trip row — the fields the statement needs off each load. */
export interface StatementLoadInput {
  loadId: string;
  loadNumber: string | null;
  origin: string;
  destination: string;
  pickupDate: string | null;
  deliveryDate: string | null;
  distanceMiles: number | null;
  /** The load's FULL gross (canonical P6 grain — Confirmed allocation, else
   *  legacy Financials), in cents. NOT the driver share. */
  grossCents: Cents;
  /** Driver-share pay for this load, in cents (the "load" line amount). */
  netCents: Cents;
  vehicles: StatementVehicleInput[];
}

/** One P6 Vehicle assigned to this specific Load. */
export interface StatementVehicleInput {
  position: number;
  vehicleInfo: string | null;
  rawVin: string | null;
  vehicleLotNumber: string | null;
}

/** A plan-backed or ad-hoc deduction feeding a deductions row. */
export interface StatementDeductionInput {
  label: string;
  thisStatementCents: Cents;
  proposedAmountCents?: Cents | null;
  kind?: "deduction" | "advance";
  sourceType?: "claim" | "plan" | "manual" | null;
  /** Plan totals, present only for plan-backed installment lines. */
  plan?: {
    totalAmountCents: Cents;
    /** appliedCents INCLUDING this statement's draw (post-finalize view). */
    appliedCents: Cents;
    installments: number;
  };
  /** Snapshot date of the SettlementLine, never the mutable plan's updatedAt. */
  date: string | null;
}

/** A recurring charge feeding a recurring row. */
export interface StatementRecurringInput {
  label: string;
  amountCents: Cents;
  category: string | null;
  flatCents: Cents;
  perMileCents: Cents;
  loadedMiles: number;
  waived?: boolean;
  waivedReason?: string | null;
}

export interface StatementCodInput {
  loadId: string;
  loadNumber: string | null;
  deliveryDate: string | null;
  paymentMethod: string;
  amountCents: Cents;
  proposedAmountCents: Cents;
  policy: "off" | "full" | "companyShare";
  policyLabel: string;
}

export interface StatementCompany {
  name: string;
  address: string | null;
  phone: string | null;
  usDot: string | null;
  mcNumber: string | null;
  /** Read-capability URL only; the private storage key never enters the VM. */
  logoUrl: string | null;
}

export interface BuildStatementInput {
  driver: {
    name: string;
    address: string | null;
    type: DriverType;
    /** 0–100 company cut; contractPercent is derived as 100 − this. */
    marginPercent: number;
    /** FLT-1 retirement: read from the canonical truckId link
     *  (truck.unitNumber), never the deprecated truckNumber mirror. NOT
     *  snapshotted at settlement time — it reads the driver's CURRENT truck
     *  before and after (unchanged behaviour from before this rename), so a
     *  reprinted historical statement shows the same thing it did yesterday. */
    unitNumber: string | null;
  };
  company: StatementCompany;
  statementNumber: number | null;
  payrollId: string | null;
  periodStart: string;
  periodEnd: string;
  loads: StatementLoadInput[];
  tripRows: StatementTripInput[];
  deductions: StatementDeductionInput[];
  recurring: StatementRecurringInput[];
  codCollected: StatementCodInput[];
  /** Earning lines that are neither a load nor a trip (Wave D: escrow
   *  release). Optional so older callers/fixtures stay valid; they MUST flow
   *  into `lines` below or the PDF's payable would disagree with the API's. */
  otherEarnings?: StatementOtherEarningInput[];
  codPolicyLabel: string;
  ledger?: {
    openingBalanceCents: Cents;
    closingBalanceCents: Cents;
    payoutCents: Cents;
  } | null;
  ytd: YtdTotals;
}

export interface StatementOtherEarningInput {
  kind: SettlementLineKind;
  label: string;
  amountCents: Cents;
  sourceType: string | null;
}
export type StatementOtherEarningRow = StatementOtherEarningInput;

export interface StatementLoadRow {
  loadId: string;
  loadNumber: string | null;
  origin: string;
  destination: string;
  pickupDate: string | null;
  deliveryDate: string | null;
  miles: number | null;
  /** The load's FULL gross in cents (what the broker pays), NOT the driver share. */
  grossCents: Cents;
  /** $/mi in cents over the FULL gross, null when the load carries no miles. */
  ratePerMileCents: Cents | null;
  contractPercent: number;
  /** The driver-share net for this trip (the immutable "load" line amount). */
  netCents: Cents;
  vehicles: StatementVehicleRow[];
}

export interface StatementVehicleRow {
  position: number;
  /** Preassembled once so the web and React-PDF renderers cannot format it differently. */
  identityLabel: string;
}

export interface StatementDeductionRow {
  label: string;
  /** Plan total for an installment line; null for an ad-hoc deduction. */
  totalCents: Cents | null;
  thisStatementCents: Cents;
  /** Balance left after this statement for a plan line; null for ad-hoc. */
  remainingCents: Cents | null;
  typeLabel: string | null;
  date: string | null;
  /** QuickManage-style notation, e.g. "Split/12". */
  splitLabel: string | null;
}

export interface StatementRecurringRow {
  label: string;
  amountCents: Cents;
  appliedAmountCents: Cents;
  waived: boolean;
  waivedReason: string | null;
  categoryLabel: string;
  operationDays: number;
  flatCents: Cents;
  perMileCents: Cents;
  loadedMiles: number;
  mileageCents: Cents;
  /** Preformatted once so both renderers show the exact same decomposition. */
  decompositionLabel: string;
}

export type StatementCodRow = StatementCodInput;

export interface StatementVM {
  header: {
    driver: {
      name: string;
      address: string | null;
      type: DriverType;
      /** 100 − marginPercent (the driver's contract share). */
      contractPercent: number;
      unitNumber: string | null;
    };
    company: StatementCompany;
    ytd: YtdTotals & { netPayCents: Cents };
  };
  meta: {
    statementNumber: number | null;
    payrollId: string | null;
    /** "Jun 29, 2026 – Jul 5, 2026" — formatDateUTC range. */
    workPeriodLabel: string;
    totalTrips: number;
    totalVehicles: number;
    totalMiles: number;
    /** "3 of 5 loads carry miles" — miles-coverage note. */
    milesCoverageLabel: string;
  };
  moneySummary: {
    carryAware: boolean;
    loadGrossCents: Cents;
    earningCents: Cents;
    recurringCents: Cents;
    deductionsCents: Cents;
    codCollectedCents: Cents;
    otherEarningsCents: Cents;
    netPayCents: Cents;
    previousBalanceCents: Cents;
    closingBalanceCents: Cents;
    payoutCents: Cents;
  };
  /** Legacy wire key retained for existing clients; these are direct-load rows. */
  trips: StatementLoadRow[];
  /** Real multi-load Trip earnings, sourced from frozen compensation snapshots. */
  tripRows: StatementTripRow[];
  deductions: StatementDeductionRow[];
  recurring: StatementRecurringRow[];
  codCollected: StatementCodRow[];
  otherEarnings: StatementOtherEarningRow[];
  codPolicyLabel: string;
}

export interface TripsFooterTotals {
  totalGrossCents: Cents;
  totalNetCents: Cents;
  totalMiles: number;
}

/**
 * Trips-table footer row totals — the single source of truth for both
 * renderers (statement-document.tsx and statement-pdf.tsx) so the on-screen
 * and PDF footer rows can never drift. Pure reduce, no re-derivation of the
 * per-trip amounts themselves (those already come from buildStatementViewModel).
 */
export function loadsFooterTotals(trips: StatementLoadRow[]): TripsFooterTotals {
  return {
    totalGrossCents: trips.reduce((sum, t) => sum + t.grossCents, 0),
    totalNetCents: trips.reduce((sum, t) => sum + t.netCents, 0),
    totalMiles: trips.reduce((sum, t) => sum + (t.miles ?? 0), 0),
  };
}

/**
 * Assemble the statement document view model. The payout is DERIVED via
 * settlement.computePayable over the SAME lines the API persists (load lines +
 * recurring + deduction lines, all as DraftLines), so the on-screen/PDF total
 * can never disagree with the finalized payable. $/mi is money.ts division
 * (roundCents), null when a load has no miles.
 */
export function buildStatementViewModel(input: BuildStatementInput): StatementVM {
  const contractPercent = 100 - input.driver.marginPercent;

  // Direct-load rows — grossCents is the Load's FULL gross (canonical grain, joined at
  // read time); netCents is the immutable driver-share "load" line amount. The
  // PAYABLE math only ever consumes the lines — trip gross is display context.
  const trips: StatementLoadRow[] = input.loads.map((l) => {
    const miles = l.distanceMiles != null && Number.isFinite(l.distanceMiles) && l.distanceMiles > 0
      ? l.distanceMiles
      : null;
    const ratePerMileCents = miles != null ? roundCents(l.grossCents / miles) : null;
    return {
      loadId: l.loadId,
      loadNumber: l.loadNumber,
      origin: l.origin,
      destination: l.destination,
      pickupDate: l.pickupDate,
      deliveryDate: l.deliveryDate,
      miles,
      grossCents: l.grossCents,
      ratePerMileCents,
      contractPercent,
      netCents: l.netCents,
      vehicles: l.vehicles.map((vehicle) => {
        const identity = [
          vehicle.vehicleInfo?.trim() || null,
          vehicle.rawVin?.trim() ? `VIN ${vehicle.rawVin.trim()}` : null,
          vehicle.vehicleLotNumber?.trim() ? `Lot ${vehicle.vehicleLotNumber.trim()}` : null,
        ].filter((part): part is string => part != null);
        return {
          position: vehicle.position,
          identityLabel: identity.length > 0
            ? identity.join(" · ")
            : `Vehicle ${vehicle.position} · details pending`,
        };
      }),
    };
  });
  const tripRows: StatementTripRow[] = input.tripRows.map((trip) => ({
    ...trip,
    loads: trip.loads.map((load) => ({ ...load })),
  }));

  // Deduction rows — remaining balance for plan-backed installment lines.
  const deductions: StatementDeductionRow[] = input.deductions.map((d) => {
    if (d.plan) {
      const remaining = d.plan.totalAmountCents - d.plan.appliedCents;
      return {
        label: d.label,
        totalCents: d.plan.totalAmountCents,
        thisStatementCents: d.thisStatementCents,
        remainingCents: remaining > 0 ? remaining : 0,
        typeLabel: "Plan",
        date: d.date,
        splitLabel: `Split/${d.plan.installments}`,
      };
    }
    return {
      label: d.label,
      totalCents: d.proposedAmountCents ?? d.thisStatementCents,
      thisStatementCents: d.thisStatementCents,
      remainingCents: null,
      typeLabel: d.sourceType === "claim"
        ? "Claim"
        : d.kind === "advance"
          ? "Advance"
          : d.sourceType === "manual"
            ? "Deduction"
            : null,
      date: d.date,
      splitLabel: null,
    };
  });

  const start = new Date(input.periodStart);
  const end = new Date(input.periodEnd);
  const operationDays = Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())
    ? 0
    : Math.max(0, dayNumberUTC(end) - dayNumberUTC(start) + 1);
  const recurring: StatementRecurringRow[] = input.recurring.map((r) => {
    const mileageCents = roundCents(r.perMileCents * r.loadedMiles);
    const decomposition = [
      r.flatCents > 0 ? `Base ${formatUSD(r.flatCents)}` : null,
      r.perMileCents > 0
        ? `${r.loadedMiles.toLocaleString("en-US")} mi × ${formatUSD(r.perMileCents)}/mi (${formatUSD(mileageCents)})`
        : null,
    ].filter((part): part is string => part != null);
    return {
      label: r.label,
      amountCents: r.amountCents,
      appliedAmountCents: r.waived ? 0 : r.amountCents,
      waived: r.waived === true,
      waivedReason: r.waivedReason ?? null,
      categoryLabel: r.category?.trim() || "Uncategorized",
      operationDays,
      flatCents: r.flatCents,
      perMileCents: r.perMileCents,
      loadedMiles: r.loadedMiles,
      mileageCents,
      decompositionLabel: decomposition.join(" + ") || formatUSD(r.amountCents),
    };
  });
  const codCollected: StatementCodRow[] = input.codCollected.map((line) => ({ ...line }));
  const otherEarnings: StatementOtherEarningRow[] = (input.otherEarnings ?? []).map((line) => ({ ...line }));

  // Build the SAME DraftLines the API persists so computePayable is the ONE
  // payout truth. Load lines add; recurring + deductions are deduction lines.
  const lines: DraftLine[] = [
    ...input.loads.map<DraftLine>((l) => ({
      kind: "load",
      loadId: l.loadId,
      label: `Load ${l.loadNumber ?? l.loadId}`,
      // The DRIVER-SHARE line amount — never the full trip gross. This feeds
      // computePayable, the one payout truth; trip grossCents is display-only.
      amountCents: l.netCents,
    })),
    ...tripRows.map<DraftLine>((trip) => ({
      kind: "trip",
      loadId: null,
      label: `Trip ${trip.tripNumber}`,
      amountCents: trip.driverEarningCents,
    })),
    ...recurring.map<DraftLine>((r) => ({
      kind: "deduction",
      loadId: null,
      label: r.label,
      amountCents: r.amountCents,
      waived: r.waived,
    })),
    ...deductions.map<DraftLine>((d) => ({
      kind: "deduction",
      loadId: null,
      label: d.label,
      amountCents: d.thisStatementCents,
    })),
    ...codCollected.map<DraftLine>((line) => ({
      kind: "cod-collected",
      loadId: line.loadId,
      label: `COD collected · Load ${line.loadNumber ?? line.loadId}`,
      amountCents: line.amountCents,
    })),
    // The stored kind decides the sign (settlement-kinds.ts), never this file.
    ...otherEarnings.map<DraftLine>((line) => ({
      kind: line.kind,
      loadId: null,
      label: line.label,
      amountCents: line.amountCents,
    })),
  ];

  // Total gross spans both earning grains: direct Loads and frozen multi-load
  // Trips. Earning remains the immutable driver-pay lines via grossPay.
  const loadGrossCents =
    trips.reduce((sum, load) => sum + load.grossCents, 0) +
    tripRows.reduce((sum, trip) => sum + trip.grossCents, 0);
  const earningCents = grossPay(lines);
  const recurringCents = recurring.reduce((s, r) => s + r.appliedAmountCents, 0);
  const deductionsCents = deductions.reduce((s, d) => s + d.thisStatementCents, 0);
  const codCollectedCents = codCollected.reduce((sum, line) => sum + line.amountCents, 0);
  const otherEarningsCents = otherEarnings.reduce((sum, line) => sum + line.amountCents, 0);
  const netPayCents = computePayable(lines);
  const ledger = input.ledger;
  if (ledger) {
    const expected = settleCarryForward(ledger.openingBalanceCents, netPayCents);
    if (expected.payoutCents !== ledger.payoutCents ||
        expected.closingBalanceCents !== ledger.closingBalanceCents) {
      throw new MoneyError("Statement ledger snapshot does not reconcile to its immutable lines");
    }
  }
  const previousBalanceCents = ledger?.openingBalanceCents ?? 0;
  // Migration cutover intentionally does not invent historical carry balances.
  const closingBalanceCents = ledger?.closingBalanceCents ?? 0;
  const payoutCents = ledger?.payoutCents ?? netPayCents;

  const totalMiles = trips.reduce((s, t) => s + (t.miles ?? 0), 0);
  const totalVehicles =
    trips.reduce((sum, trip) => sum + trip.vehicles.length, 0) +
    tripRows.reduce((sum, trip) => sum + trip.vehicleCount, 0);
  const withMiles = trips.filter((t) => t.miles != null).length;

  return {
    header: {
      driver: {
        name: input.driver.name,
        address: input.driver.address,
        type: input.driver.type,
        contractPercent,
        unitNumber: input.driver.unitNumber,
      },
      company: input.company,
      ytd: {
        grossCents: input.ytd.grossCents,
        payoutCents: input.ytd.payoutCents,
        netPayCents: input.ytd.netPayCents,
      },
    },
    meta: {
      statementNumber: input.statementNumber,
      payrollId: input.payrollId,
      workPeriodLabel: `${formatDateUTC(input.periodStart)} – ${formatDateUTC(input.periodEnd)}`,
      totalTrips: tripRows.length,
      totalVehicles,
      totalMiles,
      milesCoverageLabel: trips.length === 0
        ? "No direct-load mileage on this statement"
        : `${withMiles} of ${trips.length} direct loads carry mileage`,
    },
    moneySummary: {
      carryAware: ledger != null,
      loadGrossCents,
      earningCents,
      recurringCents,
      deductionsCents,
      codCollectedCents,
      otherEarningsCents,
      netPayCents,
      previousBalanceCents,
      closingBalanceCents,
      payoutCents,
    },
    trips,
    tripRows,
    deductions,
    recurring,
    codCollected,
    otherEarnings,
    codPolicyLabel: input.codPolicyLabel,
  };
}
