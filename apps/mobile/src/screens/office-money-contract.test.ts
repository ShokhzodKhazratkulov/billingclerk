import { describe, expect, it } from 'vitest';
import type { MobileReceivableRow } from '@/lib/finance-schemas';
import {
  officeMoneyMeta,
  oldestOverdue,
  receivableStatusTone,
} from './office-money-contract';

function receivable(overrides: Partial<MobileReceivableRow> = {}): MobileReceivableRow {
  return {
    loadId: 'load-1',
    loadNumber: 'BC-10482',
    customerName: 'Manheim',
    state: 'Invoiced',
    invoiceNumber: null,
    grossCents: 100_000,
    paidCents: null,
    dueDay: '2026-09-01',
    daysOverdue: null,
    isCod: false,
    ...overrides,
  };
}

describe('receivableStatusTone', () => {
  it('is green only for Paid — the terminal-good state', () => {
    expect(receivableStatusTone('Paid')).toBe('success');
  });

  it('is amber only for Overdue — the genuine exception', () => {
    expect(receivableStatusTone('Overdue')).toBe('warning');
  });

  it.each(['Unbilled', 'Invoiced', 'Sent'] as const)(
    'is neutral for %s — no decorative signal on a routine state',
    (state) => {
      expect(receivableStatusTone(state)).toBe('neutral');
    }
  );
});

describe('oldestOverdue', () => {
  it('returns null when nothing is overdue', () => {
    const rows = [receivable({ daysOverdue: null }), receivable({ daysOverdue: 0 })];
    expect(oldestOverdue(rows)).toBeNull();
  });

  it('returns the first row the server marked overdue', () => {
    const target = receivable({ loadId: 'load-2', daysOverdue: 5 });
    const rows = [receivable({ daysOverdue: null }), target];
    expect(oldestOverdue(rows)).toBe(target);
  });
});

describe('officeMoneyMeta', () => {
  it('is empty before the summary loads', () => {
    expect(officeMoneyMeta(null)).toBe('');
  });

  it('says "Nothing outstanding." with a period, never the old marketing line', () => {
    const summary = {
      openReceivableCents: 0,
      overdueCents: 0,
      paidThisPeriodCents: 0,
      openCount: 0,
      overdueCount: 0,
      truncated: false,
    };
    expect(officeMoneyMeta(summary)).toBe('Nothing outstanding.');
  });

  it('pluralizes the overdue count correctly', () => {
    const one = {
      openReceivableCents: 0,
      overdueCents: 100,
      paidThisPeriodCents: 0,
      openCount: 1,
      overdueCount: 1,
      truncated: false,
    };
    expect(officeMoneyMeta(one)).toBe('1 receivable overdue');
    expect(officeMoneyMeta({ ...one, overdueCount: 3 })).toBe('3 receivables overdue');
  });
});
