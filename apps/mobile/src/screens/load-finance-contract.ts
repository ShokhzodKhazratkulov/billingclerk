/**
 * What `load-finance-screen.tsx` DECIDES (composition rebuild, B3b).
 *
 * Zero server imports, zero RN imports — same shape as `load-detail-contract.ts`.
 * This module owns the one status word this screen shows (folding invoice state
 * and the COD flag into ONE `StatusIndicator` rather than two stacked pills) and
 * the flat detail-row list, in `LoadMoneyRow`'s own shape: cents kept as `Cents`,
 * formatted only at the render edge (C-5 — this module never stringifies money).
 */
import { cents, formatDateUTC } from '@/domain/format';
import type { Cents } from '@/domain/types';
import type { LoadFinanceResponse } from '@/lib/finance-schemas';

export type LoadFinance = LoadFinanceResponse['finance'];
export type LoadFinanceStatusTone = 'success' | 'warning' | 'neutral';

/**
 * The old screen drew two `StatusPill`s side by side (invoice state + a bare
 * "COD" pill). One `StatusIndicator` now carries both facts in one label — COD
 * is the more operationally urgent fact when it is true, so it always joins
 * the state rather than replacing it.
 */
export function loadFinanceStatusLabel(finance: LoadFinance): string {
  return finance.isCod ? `${finance.state} · ${finance.paymentMethod ?? "COD"}` : finance.state;
}

/** Amber for COD (cash still to collect) or a genuinely overdue invoice;
 *  green only for an invoice actually Paid; neutral otherwise. */
export function loadFinanceStatusTone(finance: LoadFinance): LoadFinanceStatusTone {
  if (finance.isCod) return 'warning';
  if (finance.state === 'Paid') return 'success';
  if (finance.state === 'Overdue') return 'warning';
  return 'neutral';
}

export interface LoadFinanceDetailRow {
  id: string;
  label: string;
  valueCents: Cents | null;
  valueText: string | null;
}

/** The flat ledger rows, in display order — a screen concern turned into a
 *  pure decision so it is testable without mounting anything. */
export function loadFinanceDetailRows(finance: LoadFinance): LoadFinanceDetailRow[] {
  const rows: LoadFinanceDetailRow[] = [
    {
      id: 'gross',
      label: 'Gross',
      valueCents: finance.grossCents === null ? null : cents(finance.grossCents),
      valueText: null,
    },
  ];

  if (finance.executionScope === 'trip') {
    rows.push({
      id: 'trip-basis',
      label: 'Driver pay',
      valueCents: null,
      valueText: `Calculated once for Trip ${finance.tripNumber ?? finance.tripId ?? '—'}, not per load`,
    });
  } else {
    rows.push({
      id: 'driver-pay',
      label: 'Driver pay',
      valueCents: finance.driverPayCents === null ? null : cents(finance.driverPayCents),
      valueText: null,
    });
    rows.push({
      id: 'contribution',
      label: 'Contribution',
      valueCents: finance.netCents === null ? null : cents(finance.netCents),
      valueText: null,
    });
  }

  rows.push({
    id: 'received',
    label: 'Received',
    // null renders "—" (UNKNOWN), never "$0.00": a measured zero and an
    // unmeasured amount are different facts.
    valueCents: finance.paidCents === null ? null : cents(finance.paidCents),
    valueText: null,
  });
  rows.push({
    id: 'due',
    label: 'Due',
    valueCents: null,
    valueText: formatDateUTC(finance.dueDay, 'No due date'),
  });
  if (finance.paidDay) {
    rows.push({ id: 'paid', label: 'Paid', valueCents: null, valueText: formatDateUTC(finance.paidDay) });
  }
  if (finance.paymentReference) {
    rows.push({
      id: 'reference',
      label: 'Reference',
      valueCents: null,
      valueText: finance.paymentReference,
    });
  }
  if (finance.isCod && finance.codAmountCents !== null) {
    rows.push({ id: 'cod-due', label: `${finance.paymentMethod ?? 'COD'} due at ${(finance.collectionStage ?? 'Delivery').toLowerCase()}`, valueCents: cents(finance.codAmountCents), valueText: null });
  }
  return rows;
}

/** Why "Record payment" is unavailable, in the operator's language. Mirrors
 *  the server's `markPaidBlockedReason` one-for-one so the phone never invents
 *  an explanation the books would not give. */
export const MARK_PAID_BLOCKED_LABEL: Record<'cod' | 'unbilled' | 'paid', string> = {
  cod: 'Driver collection — outside invoice receivables',
  unbilled: 'Not yet invoiced',
  paid: 'Already paid',
};
