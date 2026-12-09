import { describe, expect, it } from 'vitest';
import { demoLoads } from '@/domain/fixtures';
import { cents } from '@/domain/format';
import { todayModel } from '@/domain/today';
import type { DashboardMetric, MobileLoad } from '@/domain/types';
import {
  accountantLedgerRows,
  focusCardModel,
  loadsSectionMeta,
  todayLoadRows,
} from './operations-today-contract';

function metric(overrides: Partial<DashboardMetric>): DashboardMetric {
  return {
    key: 'ops.activeLoads',
    label: 'Active loads',
    shortLabel: 'Active',
    value: '0',
    detail: 'Current visible scope',
    tone: 'default',
    ...overrides,
  };
}

function load(overrides: Partial<MobileLoad>): MobileLoad {
  const base = demoLoads[0];
  return { ...base, ...overrides };
}

describe('todayLoadRows', () => {
  it('caps at the requested limit and preserves order when nothing is at risk', () => {
    const noRisk = [
      load({ id: 'a', delayReason: null }),
      load({ id: 'b', delayReason: null }),
      load({ id: 'c', delayReason: null }),
    ];
    const rows = todayLoadRows(noRisk, 2);
    expect(rows).toHaveLength(2);
    expect(rows[0].id).toBe('a');
    expect(rows[1].id).toBe('b');
  });

  it('sorts an at-risk load ahead of ordinary ones, even from further back in the list', () => {
    // load-003 (index 2) is the only demo load carrying a delayReason.
    const rows = todayLoadRows(demoLoads, 3);
    expect(rows[0].id).toBe('load-003');
  });

  it('preserves relative order among loads of the same risk rank (a stable sort)', () => {
    const rows = todayLoadRows(demoLoads, demoLoads.length);
    const nonRisk = rows.filter((row) => !row.delayReason).map((row) => row.id);
    const nonRiskOriginalOrder = demoLoads
      .filter((item) => !item.delayReason)
      .map((item) => item.id);
    expect(nonRisk).toEqual(nonRiskOriginalOrder);
  });
});

describe('loadsSectionMeta', () => {
  it('reads an honest total, never a "shown of total" claim', () => {
    expect(loadsSectionMeta(5)).toBe('5 loads');
    expect(loadsSectionMeta(1)).toBe('1 load');
    expect(loadsSectionMeta(0)).toBe('0 loads');
  });
});

describe('focusCardModel', () => {
  it('never repeats the load number in more than one of the three slots', () => {
    const model = focusCardModel(
      'owner',
      { title: 'Review load BC-10476', detail: 'x', loadId: 'load-003', loadNumber: 'BC-10476' },
      demoLoads
    );
    const numberHits = [model.eyebrow, model.title, model.meta].filter((slot) =>
      slot.includes('BC-10476')
    );
    expect(numberHits).toHaveLength(1);
    expect(model.title).toContain('BC-10476');
  });

  it('eyebrow is the reason ("At risk"), meta is the deciding fact, for an at-risk load', () => {
    const model = focusCardModel(
      'owner',
      { title: 'x', detail: 'x', loadId: 'load-003', loadNumber: 'BC-10476' },
      demoLoads
    );
    expect(model.eyebrow).toBe('At risk');
    expect(model.meta).toContain('Auction release pending');
    expect(model.meta).toContain('since');
  });

  it('uses "Review" for every office role except read-only, which uses "View"', () => {
    const owner = focusCardModel(
      'owner',
      { title: 'x', detail: 'x', loadId: 'load-001', loadNumber: 'BC-10482' },
      demoLoads
    );
    const readonly = focusCardModel(
      'readonly',
      { title: 'x', detail: 'x', loadId: 'load-001', loadNumber: 'BC-10482' },
      demoLoads
    );
    expect(owner.title.startsWith('Review')).toBe(true);
    expect(readonly.title.startsWith('View')).toBe(true);
  });

  it('falls back to the action title/detail when there is no load to select', () => {
    const model = focusCardModel(
      'owner',
      { title: 'Open loads', detail: 'No loads are currently visible in this account', loadId: null, loadNumber: null },
      demoLoads
    );
    expect(model.eyebrow).toBe('Next');
    expect(model.title).toBe('Open loads');
    expect(model.loadId).toBeNull();
  });
});

describe('accountantLedgerRows', () => {
  it('renders exactly the two real money rows — Overdue and COD due', () => {
    const accountant = todayModel('accountant', demoLoads);
    const rows = accountantLedgerRows(accountant.metrics, demoLoads);
    expect(rows.map((row) => row.key)).toEqual([
      'accountant.overdueValue',
      'accountant.cod',
    ]);
    expect(rows.map((row) => row.label)).toEqual(['Overdue', 'COD due']);
  });

  it('warns Overdue whenever its own figure is positive', () => {
    const rows = accountantLedgerRows(
      [
        metric({ key: 'accountant.overdueValue', shortLabel: 'Overdue', value: '$1,050', tone: 'danger' }),
        metric({ key: 'accountant.cod', shortLabel: 'COD due', value: '$0', tone: 'default' }),
      ],
      []
    );
    expect(rows).toEqual([
      { key: 'accountant.overdueValue', label: 'Overdue', value: '$1,050', warn: true },
      { key: 'accountant.cod', label: 'COD due', value: '$0', warn: false },
    ]);
  });

  it('warns COD due only once a COD load has actually been DELIVERED with cash outstanding', () => {
    const metrics = [
      metric({ key: 'accountant.overdueValue', shortLabel: 'Overdue', value: '$0', tone: 'default' }),
      metric({ key: 'accountant.cod', shortLabel: 'COD due', value: '$1,150', tone: 'warning' }),
    ];

    const notYetDelivered = accountantLedgerRows(metrics, [
      load({ id: 'x', isCod: true, status: 'Pending', codAmountCents: cents(115000) }),
    ]);
    expect(notYetDelivered.find((row) => row.key === 'accountant.cod')?.warn).toBe(false);

    const delivered = accountantLedgerRows(metrics, [
      load({ id: 'x', isCod: true, status: 'Delivered', codAmountCents: cents(115000) }),
    ]);
    expect(delivered.find((row) => row.key === 'accountant.cod')?.warn).toBe(true);
  });

  it('omits a row entirely when the model does not carry that key', () => {
    const rows = accountantLedgerRows(
      [metric({ key: 'accountant.overdueValue', shortLabel: 'Overdue', value: '$1,050', tone: 'danger' })],
      []
    );
    expect(rows).toEqual([
      { key: 'accountant.overdueValue', label: 'Overdue', value: '$1,050', warn: true },
    ]);
  });
});
