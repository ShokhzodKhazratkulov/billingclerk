/**
 * What `settlement-detail-screen.tsx` DECIDES (composition rebuild, B3b).
 *
 * Zero server imports, zero RN imports — same shape as `driver-earnings-contract.ts`,
 * whose `driverEarningsStatusTone` this module reuses rather than forking: both
 * screens read the SAME `LatestSettlementStatement`, and a statement is either
 * Paid or it is not, regardless of which screen is asking.
 */
import { cents } from '@/domain/format';
import type { Cents } from '@/domain/types';
import type { LatestSettlementStatement } from '@/lib/schemas';

export interface PaySummaryRow {
  id: string;
  label: string;
  amountCents: Cents;
  debit: boolean;
  strong: boolean;
  /** A hairline divider goes ABOVE this row — separates "what it's made of"
   *  from "what it settles to". */
  dividerBefore: boolean;
}

/**
 * The reconciling money rows, in display order. Zero-value optional lines
 * (COD/recurring/deductions/carry balances) are omitted rather than shown as
 * "$0.00" — the same convention `driverEarningsReconciliationLines` uses.
 */
export function settlementPaySummaryRows(
  statement: LatestSettlementStatement
): PaySummaryRow[] {
  const money = statement.moneySummary;
  const netPayCents = cents(money.netPayCents);
  const payoutCents = cents(money.payoutCents);
  // B2-6a: "Net pay $1,665.00" used to sit directly above "Payout
  // $1,665.00" — the SAME figure, both rendered in the row's bold value
  // style, reading as an accidental duplicate. Net pay and payout only ever
  // differ when a carried balance moves between them; when they are equal,
  // "Net pay" IS the terminal row and takes the strong styling itself
  // instead of a second "Payout" row repeating it.
  const payoutDiffersFromNetPay = payoutCents !== netPayCents;
  const rows: PaySummaryRow[] = [
    { id: 'gross', label: 'Total gross', amountCents: cents(money.loadGrossCents), debit: false, strong: false, dividerBefore: false },
    { id: 'earnings', label: 'Your earnings', amountCents: cents(money.earningCents), debit: false, strong: false, dividerBefore: false },
  ];
  if (money.codCollectedCents !== 0) {
    rows.push({ id: 'cod', label: 'COD already collected', amountCents: cents(money.codCollectedCents), debit: true, strong: false, dividerBefore: false });
  }
  if (money.recurringCents !== 0) {
    rows.push({ id: 'recurring', label: 'Recurring charges', amountCents: cents(money.recurringCents), debit: true, strong: false, dividerBefore: false });
  }
  if (money.deductionsCents !== 0) {
    rows.push({ id: 'deductions', label: 'Deductions', amountCents: cents(money.deductionsCents), debit: true, strong: false, dividerBefore: false });
  }
  rows.push({
    id: 'net-pay',
    label: 'Net pay',
    amountCents: netPayCents,
    debit: false,
    strong: !payoutDiffersFromNetPay,
    dividerBefore: true,
  });
  if (money.carryAware) {
    rows.push({ id: 'previous-balance', label: 'Previous balance', amountCents: cents(money.previousBalanceCents), debit: false, strong: false, dividerBefore: false });
    rows.push({ id: 'closing-balance', label: 'Closing balance', amountCents: cents(money.closingBalanceCents), debit: false, strong: false, dividerBefore: false });
  }
  if (payoutDiffersFromNetPay) {
    rows.push({ id: 'payout', label: 'Payout', amountCents: payoutCents, debit: false, strong: true, dividerBefore: false });
  }
  return rows;
}

/**
 * Pure, testable pluralization for a counted noun. The trip row's counts
 * line used to hardcode the plural ("1 load · 1 broker · 1 pickups · 1
 * deliveries") regardless of count — this is the one place any counts line
 * decides its word, so the always-plural bug cannot come back in whatever
 * screen renders these counts (this row folded them into a single "loads ·
 * pay basis" meta line instead — B2-6b — the trip detail screen they now
 * belong on can use this same helper).
 */
export function pluralizeCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export interface SettlementTripRow {
  id: string;
  title: string;
  /** "{loads} · {pay basis}", e.g. "BC-10482 · Manheim · 80% of trip gross".
   *  The per-load/broker/pickup/delivery counts line this replaced belongs on
   *  the trip detail screen, not repeated here beside the same numbers. */
  meta: string;
  earningCents: Cents;
}

export function settlementTripRows(
  statement: LatestSettlementStatement
): SettlementTripRow[] {
  return statement.tripRows.map((trip) => {
    const loadsLine = trip.loads
      .map((load) => `${load.loadNumber ?? load.loadId} · ${load.customerName}`)
      .join(' · ');
    return {
      id: trip.tripId,
      title: `Trip ${trip.tripNumber}`,
      meta: [loadsLine, trip.payBasisLabel].filter(Boolean).join(' · '),
      earningCents: cents(trip.driverEarningCents),
    };
  });
}

export interface SettlementDirectLoadRow {
  id: string;
  title: string;
  route: string;
  deliveryDate: string | null;
  netCents: Cents;
}

export function settlementDirectLoadRows(
  statement: LatestSettlementStatement
): SettlementDirectLoadRow[] {
  return statement.trips.map((load) => ({
    id: load.loadId,
    title: load.loadNumber ?? 'Load',
    route: `${load.origin} → ${load.destination}`,
    deliveryDate: load.deliveryDate,
    netCents: cents(load.netCents),
  }));
}
