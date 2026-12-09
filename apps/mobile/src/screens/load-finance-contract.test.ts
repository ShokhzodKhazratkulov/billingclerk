import { describe, expect, it } from 'vitest';
import type { LoadFinanceResponse } from '@/lib/finance-schemas';
import {
  loadFinanceDetailRows,
  loadFinanceStatusLabel,
  loadFinanceStatusTone,
} from './load-finance-contract';

type Finance = LoadFinanceResponse['finance'];

function finance(overrides: Partial<Finance> = {}): Finance {
  return {
    loadId: 'load-1',
    loadNumber: 'BC-10482',
    customerName: 'Manheim',
    state: 'Invoiced',
    invoiceNumber: null,
    executionScope: 'directLoad',
    tripId: null,
    tripNumber: null,
    grossCents: 100_000,
    driverPayCents: 40_000,
    netCents: 20_000,
    paidCents: null,
    paidDay: null,
    dueDay: '2026-09-15',
    paymentReference: null,
    isCod: false,
    codAmountCents: null,
    canMarkPaid: true,
    markPaidBlockedReason: null,
    ...overrides,
  };
}

describe('loadFinanceStatusLabel / loadFinanceStatusTone', () => {
  it('folds a COD load into ONE label, never a second pill', () => {
    const f = finance({ isCod: true, state: 'Invoiced' });
    expect(loadFinanceStatusLabel(f)).toBe('Invoiced · COD');
    expect(loadFinanceStatusTone(f)).toBe('warning');
  });

  it('is green only for a Paid, non-COD invoice', () => {
    const f = finance({ state: 'Paid', isCod: false });
    expect(loadFinanceStatusLabel(f)).toBe('Paid');
    expect(loadFinanceStatusTone(f)).toBe('success');
  });

  it('is amber for a genuinely Overdue invoice', () => {
    expect(loadFinanceStatusTone(finance({ state: 'Overdue' }))).toBe('warning');
  });

  it('is neutral for a routine, non-overdue, non-COD state', () => {
    expect(loadFinanceStatusTone(finance({ state: 'Sent' }))).toBe('neutral');
  });

  it('COD always outranks the invoice state for tone, even Paid', () => {
    expect(loadFinanceStatusTone(finance({ state: 'Paid', isCod: true }))).toBe('warning');
  });
});

describe('loadFinanceDetailRows', () => {
  it('shows Driver pay and Contribution for a direct load', () => {
    const rows = loadFinanceDetailRows(finance());
    expect(rows.map((row) => row.id)).toEqual(['gross', 'driver-pay', 'contribution', 'received', 'due']);
  });

  it('replaces per-load driver pay with a Trip note when execution is scoped to a Trip', () => {
    const rows = loadFinanceDetailRows(
      finance({ executionScope: 'trip', tripNumber: 'T-9001' })
    );
    const tripRow = rows.find((row) => row.id === 'trip-basis');
    expect(tripRow?.valueText).toContain('Trip T-9001');
    expect(rows.some((row) => row.id === 'driver-pay')).toBe(false);
  });

  it('never lets an unmeasured amount fall back to zero', () => {
    const rows = loadFinanceDetailRows(finance({ paidCents: null }));
    const received = rows.find((row) => row.id === 'received');
    expect(received?.valueCents).toBeNull();
  });

  it('appends Paid / Reference / COD due only when the finance record carries them', () => {
    const rows = loadFinanceDetailRows(
      finance({
        paidDay: '2026-09-18',
        paymentReference: 'CHK-4471',
        isCod: true,
        codAmountCents: 5_000,
      })
    );
    expect(rows.map((row) => row.id)).toEqual([
      'gross',
      'driver-pay',
      'contribution',
      'received',
      'due',
      'paid',
      'reference',
      'cod-due',
    ]);
  });
});
