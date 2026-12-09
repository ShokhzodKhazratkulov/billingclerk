/**
 * Settlement statement view model — paystub shaping, not a table dump.
 *
 * Pure functions over integer CENTS. Nothing here re-derives money: the server
 * is the single source of settlement truth (src/lib/money.ts semantics), and
 * this layer only decides what a driver sees and in what order.
 *
 * Deliberately NOT recomputing net pay from the parts. If a stored total ever
 * disagrees with the sum of its lines, the driver must see the authoritative
 * figure, not a client-side reconstruction that quietly papers over the
 * discrepancy.
 */

import type { Cents } from "../../money";

export interface StatementSourceLine {
  label: string;
  amountCents: number;
}

export interface StatementSource {
  meta: {
    statementNumber: number;
    workPeriodLabel: string;
    totalTrips: number;
    totalMiles: number | null;
    milesCoverageLabel: string | null;
  };
  moneySummary: {
    loadGrossCents: number;
    earningCents: number;
    recurringCents: number;
    deductionsCents: number;
    codCollectedCents: number;
    netPayCents: number;
    previousBalanceCents: number;
    closingBalanceCents: number;
    payoutCents: number;
    codPolicyLabel?: string | null;
  };
  deductions?: StatementSourceLine[];
  recurring?: StatementSourceLine[];
  codCollected?: StatementSourceLine[];
}

/** How a row reads on screen. Drives colour and sign, never the value itself. */
export type StatementRowTone = "neutral" | "money-in" | "money-out" | "total";

export interface StatementRowVM {
  label: string;
  /** Plain-language explanation, shown under the label where one helps. */
  hint?: string;
  amountCents: Cents;
  tone: StatementRowTone;
  /** Renders with extra weight — the figure a driver looks for first. */
  emphasis?: boolean;
}

export interface StatementGroupVM {
  title: string;
  rows: StatementRowVM[];
  /** Group total in cents, or null for groups where a subtotal adds nothing. */
  subtotalCents: Cents | null;
}

export interface StatementVM {
  statementNumber: number;
  periodLabel: string;
  tripsLabel: string;
  milesLabel: string | null;
  groups: StatementGroupVM[];
  /** The single number the driver actually cares about. */
  payoutCents: Cents;
  payoutLabel: string;
  /** True when a carried balance is in play, which needs explaining. */
  hasCarryForward: boolean;
}

/**
 * Plain-language labels.
 *
 * Deduction rows arrive with internal wording ("cod-collected", "recurring").
 * A driver reading their pay should never have to decode system vocabulary, so
 * unknown labels pass through unchanged rather than being mangled.
 */
const FRIENDLY_LABEL: Record<string, string> = {
  "cod-collected": "Cash you collected",
  recurring: "Recurring deduction",
  advance: "Advance repayment",
};

export function friendlyLabel(raw: string): string {
  return FRIENDLY_LABEL[raw] ?? raw;
}

function toRows(lines: readonly StatementSourceLine[], tone: StatementRowTone): StatementRowVM[] {
  return lines.map((line) => ({
    label: friendlyLabel(line.label),
    amountCents: line.amountCents,
    tone,
  }));
}

function sum(lines: readonly StatementSourceLine[]): Cents {
  return lines.reduce((total, line) => total + line.amountCents, 0);
}

/**
 * Build the paystub.
 *
 * Group order follows how a driver reads a statement: what they earned, then
 * what came out and why, then what they are owed. Empty groups are dropped
 * rather than rendered as headers with nothing beneath them.
 */
export function toStatementVM(source: StatementSource): StatementVM {
  const money = source.moneySummary;
  const deductions = source.deductions ?? [];
  const recurring = source.recurring ?? [];
  const codCollected = source.codCollected ?? [];

  const groups: StatementGroupVM[] = [];

  groups.push({
    title: "Earnings",
    rows: [
      {
        label: "Total gross",
        hint: "What customers paid for these Trips and direct loads",
        amountCents: money.loadGrossCents,
        tone: "neutral",
      },
      {
        label: "Your share",
        amountCents: money.earningCents,
        tone: "money-in",
        emphasis: true,
      },
    ],
    subtotalCents: null,
  });

  if (codCollected.length > 0 || money.codCollectedCents !== 0) {
    groups.push({
      title: "Cash collected",
      rows:
        codCollected.length > 0
          ? toRows(codCollected, "money-out")
          : [
              {
                label: "Cash you collected",
                hint: money.codPolicyLabel ?? undefined,
                amountCents: money.codCollectedCents,
                tone: "money-out",
              },
            ],
      // COD nets out because the driver already holds that cash — showing the
      // subtotal makes the deduction legible instead of surprising.
      subtotalCents:
        codCollected.length > 0 ? sum(codCollected) : money.codCollectedCents,
    });
  }

  const outgoings = [...deductions, ...recurring];
  if (outgoings.length > 0 || money.deductionsCents !== 0 || money.recurringCents !== 0) {
    groups.push({
      title: "Deductions",
      rows:
        outgoings.length > 0
          ? toRows(outgoings, "money-out")
          : [
              {
                label: "Deductions",
                amountCents: money.deductionsCents + money.recurringCents,
                tone: "money-out",
              },
            ],
      subtotalCents:
        outgoings.length > 0 ? sum(outgoings) : money.deductionsCents + money.recurringCents,
    });
  }

  const hasCarryForward =
    money.previousBalanceCents !== 0 || money.closingBalanceCents !== 0;

  const totalRows: StatementRowVM[] = [
    { label: "Net pay", amountCents: money.netPayCents, tone: "neutral" },
  ];
  if (hasCarryForward) {
    totalRows.push(
      {
        label: "Brought forward",
        hint: "Balance carried from your last statement",
        amountCents: money.previousBalanceCents,
        tone: "neutral",
      },
      {
        label: "Carried forward",
        hint: "Balance moving to your next statement",
        amountCents: money.closingBalanceCents,
        tone: "neutral",
      }
    );
  }
  totalRows.push({
    label: "Payout",
    amountCents: money.payoutCents,
    tone: "total",
    emphasis: true,
  });

  groups.push({ title: "Total", rows: totalRows, subtotalCents: null });

  return {
    statementNumber: source.meta.statementNumber,
    periodLabel: source.meta.workPeriodLabel,
    tripsLabel: `${source.meta.totalTrips} trip${source.meta.totalTrips === 1 ? "" : "s"}`,
    milesLabel:
      source.meta.totalMiles != null
        ? `${source.meta.totalMiles.toLocaleString()} mi`
        : null,
    groups,
    // Taken from the server, never recomputed from the rows above.
    payoutCents: money.payoutCents,
    payoutLabel: "Payout",
    hasCarryForward,
  };
}
