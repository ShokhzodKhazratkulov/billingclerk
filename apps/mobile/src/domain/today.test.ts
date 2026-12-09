import { describe, expect, it } from 'vitest';
import { demoLoads, visibleDemoLoads } from './fixtures';
import { todayModel } from './today';

describe('today model', () => {
  it('derives every role metric from the supplied loads', () => {
    const empty = todayModel('owner', []);
    expect(empty.action.loadId).toBeNull();
    expect(empty.metrics.map((metric) => metric.value)).toEqual(['0', '0', '0', '0']);

    // Four active of five visible: load-004 is delivered, and load-005 is the
    // three-vehicle demo load.
    const owner = todayModel('owner', demoLoads);
    expect(owner.metrics.map((metric) => metric.value)).toEqual(['4', '1', '1', '5']);
    expect(owner.action.loadId).toBe('load-003');
  });

  it('carries the load number for the instrument overline (composition rebuild, spec §9) — null with no load', () => {
    // The overline reads the load number, or "Next" with nothing to act on —
    // never a role-flavored word like "NEXT FINANCIAL CHECK".
    expect(todayModel('owner', []).action.loadNumber).toBeNull();
    expect(todayModel('owner', demoLoads).action.loadNumber).toBe('BC-10476');
    expect(todayModel('accountant', demoLoads).action.loadNumber).toBe('BC-10476');
    expect(todayModel('readonly', demoLoads).action.loadNumber).toBe('BC-10476');
  });

  it('keeps driver summaries scoped to that driver and in integer cents', () => {
    const driver = todayModel('driver', visibleDemoLoads('driver'));
    expect(driver.action.loadId).toBe('load-001');
    expect(driver.metrics).toEqual([
      {
        key: 'driver.activeLoads',
        label: 'Active loads',
        shortLabel: 'Active loads',
        value: '3',
        detail: 'Assigned to this driver',
        tone: 'info',
      },
      {
        key: 'driver.pay',
        label: 'Active load pay',
        shortLabel: 'Active pay',
        // 585.00 + 747.50 + 1,210.00
        value: '$2,543',
        detail: 'Active loads, not settled pay',
        tone: 'success',
      },
      {
        key: 'driver.cod',
        label: 'COD value',
        shortLabel: 'COD due',
        value: '$1,150',
        detail: 'Active loads only',
        tone: 'warning',
      },
      // No `driver.inspectionsStarted`. It counted `load.inspection !== null`,
      // true after the first photo, so it called a car inspected on one
      // picture — and nothing rendered it.
    ]);
  });

  it('derives accountant values without fixture-only dashboard constants', () => {
    const accountant = todayModel('accountant', demoLoads);
    expect(accountant.metrics.map((metric) => metric.value)).toEqual([
      '0',
      // 900 + 1,150 + 800 + 1,050 + 1,860
      '$5,760',
      '$1,050',
      '$1,150',
    ]);
  });
});
