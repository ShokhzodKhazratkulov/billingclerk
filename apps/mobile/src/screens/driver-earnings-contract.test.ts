import { describe, expect, it } from 'vitest';
import { APP_ROLES } from '@/domain/types';
import type { LatestSettlementStatement } from '@/lib/schemas';
import {
  driverEarningsFixtureFor,
  driverEarningsFixtureStatement,
  driverEarningsLineItems,
  driverEarningsReconciliationLines,
  driverEarningsStatusTone,
  driverEarningsTruncationLabel,
} from './driver-earnings-contract';

function statement(overrides: Partial<LatestSettlementStatement> = {}): LatestSettlementStatement {
  return { ...driverEarningsFixtureStatement(), ...overrides };
}

describe('driverEarningsFixtureFor', () => {
  it('is unreachable when isDemo is false, for every role including driver', () => {
    for (const role of APP_ROLES) {
      expect(driverEarningsFixtureFor(false, role)).toBeNull();
    }
  });

  it('is reachable only for the demo driver role', () => {
    for (const role of APP_ROLES) {
      const fixture = driverEarningsFixtureFor(true, role);
      if (role === 'driver') {
        expect(fixture).not.toBeNull();
      } else {
        expect(fixture).toBeNull();
      }
    }
  });

  it('returns a statement matching the settlement response shape', () => {
    const fixture = driverEarningsFixtureFor(true, 'driver');
    expect(fixture?.status).toBe('Paid');
    expect(fixture?.meta.workPeriodLabel).toBe('Aug 11 – Aug 17');
    expect(fixture?.tripRows.length).toBeGreaterThanOrEqual(2);
  });
});

describe('driver earnings fixture money is integer cents', () => {
  it('every money field on the fixture is a safe integer, never a Float', () => {
    const fixture = driverEarningsFixtureStatement();
    const moneyFields = Object.values(fixture.moneySummary).filter(
      (value): value is number => typeof value === 'number'
    );
    expect(moneyFields.length).toBeGreaterThan(0);
    for (const value of moneyFields) {
      expect(Number.isSafeInteger(value)).toBe(true);
    }
    for (const trip of fixture.tripRows) {
      expect(Number.isSafeInteger(trip.driverEarningCents)).toBe(true);
    }
  });

  it('the payout total is positive and matches the net pay it stands in for', () => {
    const fixture = driverEarningsFixtureStatement();
    expect(fixture.moneySummary.payoutCents).toBeGreaterThan(0);
    expect(fixture.moneySummary.payoutCents).toBe(fixture.moneySummary.netPayCents);
  });
});

/**
 * F1(a): the server's own settlement invariants
 * (`finance-reconciliation.test.ts:283-285`) apply to this fixture exactly
 * as they apply to a real statement — a fixture is not exempt just because
 * nothing enforces it at runtime.
 *
 * FIXED AGAIN (panel round-2, P3, test (c)): the trip rows are the driver's
 * OWN share per trip (`src/lib/statement.ts:293`), and what they sum to is
 * `earningCents` — NOT `loadGrossCents`, which is the broker-paid figure
 * (`src/lib/statement.ts:407`). The fixture used to keep the two equal (a
 * driver keeping 100% of every load's gross), which let the old assertion
 * below pass for the wrong reason and hid the exact defect P1 fixed. This
 * fixture now carries a realistic 20% company cut, so the two genuinely
 * disagree — `loadGrossCents` 285,000 vs `earningCents` 228,000.
 */
describe('driver earnings fixture cross-foots the server invariants', () => {
  it('the trip rows sum EXACTLY to earnings, not the (larger) broker-paid trip gross', () => {
    const fixture = driverEarningsFixtureStatement();
    const summed = fixture.tripRows.reduce(
      (total, trip) => total + trip.driverEarningCents,
      0
    );
    expect(summed).toBe(fixture.moneySummary.earningCents);
    // A fixture where trip gross happens to equal earnings would pass the
    // assertion above even with the P1 defect (loadGrossCents used as the
    // reconciliation figure) restored — this pins that the fixture is a
    // genuine 20% cut, not another degenerate 100%-passthrough case.
    expect(fixture.moneySummary.earningCents).not.toBe(fixture.moneySummary.loadGrossCents);
  });

  it('earnings − recurring − deductions equals net pay', () => {
    const fixture = driverEarningsFixtureStatement();
    const { earningCents, recurringCents, deductionsCents, netPayCents } =
      fixture.moneySummary;
    expect(earningCents - recurringCents - deductionsCents).toBe(netPayCents);
  });
});

describe('driverEarningsStatusTone', () => {
  it('Paid is the only status that earns the success (green) tone', () => {
    expect(driverEarningsStatusTone('Paid')).toBe('success');
  });

  it('Finalized — the one other real status — reads neutral, never a borrowed green', () => {
    expect(driverEarningsStatusTone('Finalized')).toBe('neutral');
  });
});

describe('driverEarningsLineItems', () => {
  it('caps at 3 rows even when the statement carries more trips', () => {
    const base = driverEarningsFixtureStatement();
    const many = statement({
      tripRows: [
        ...base.tripRows,
        { ...base.tripRows[0], tripId: 'demo-trip-4', tripNumber: 'T-99999' },
      ],
    });
    expect(driverEarningsLineItems(many)).toHaveLength(3);
  });

  it('labels a Trip row with the LOAD number, not the bare Trip number, so it cross-references Dispatch/Load detail', () => {
    const rows = driverEarningsLineItems(driverEarningsFixtureStatement());
    expect(rows[0]).toEqual({ id: 'demo-trip-1', label: 'Trip BC-10482', amountCents: 84_000 });
    expect(rows).toHaveLength(3);
  });

  it('never labels a multi-load Trip with a single load number (the amount is the whole trip)', () => {
    const statement = driverEarningsFixtureStatement();
    const first = statement.tripRows[0];
    const multi = {
      ...first,
      loads: [
        { ...first.loads[0], loadNumber: 'BC-10482' },
        { ...first.loads[0], loadId: 'demo-load-2', loadNumber: 'BC-10490' },
        { ...first.loads[0], loadId: 'demo-load-3', loadNumber: 'BC-10501' },
      ],
    };
    const rows = driverEarningsLineItems({ ...statement, tripRows: [multi] });
    expect(rows[0].label).toBe('Trip BC-10482 +2 more');
  });

  it('falls back to the bare Trip number when a Trip references no load', () => {
    const base = driverEarningsFixtureStatement();
    const noLoad = statement({
      tripRows: [{ ...base.tripRows[0], loads: [] }],
    });
    expect(driverEarningsLineItems(noLoad)[0].label).toBe('Trip T-10482');
  });

  it('falls back to "Load" when a trip has no loadNumber', () => {
    const noNumber = statement({
      tripRows: [],
      trips: [{
        loadId: 'direct-1',
        loadNumber: null,
        origin: 'A',
        destination: 'B',
        pickupDate: null,
        deliveryDate: null,
        netCents: 1,
      }],
    });
    expect(driverEarningsLineItems(noNumber)[0].label).toBe('Direct · Load');
  });

  it('returns an empty list for a statement with no trips', () => {
    expect(driverEarningsLineItems(statement({ trips: [], tripRows: [] }))).toEqual([]);
  });
});

describe('driverEarningsTruncationLabel', () => {
  it('says nothing when every trip is already shown (N=3)', () => {
    const three = statement({ tripRows: driverEarningsFixtureStatement().tripRows });
    expect(three.tripRows).toHaveLength(3);
    expect(driverEarningsTruncationLabel(three)).toBeNull();
  });

  it('owns up to the hidden rows when the statement carries more than 3 (N=5)', () => {
    const base = driverEarningsFixtureStatement();
    const five = statement({
      tripRows: [
        ...base.tripRows,
        { ...base.tripRows[0], tripId: 'demo-trip-4', tripNumber: 'T-10600' },
        { ...base.tripRows[0], tripId: 'demo-trip-5', tripNumber: 'T-10601' },
      ],
    });
    expect(five.tripRows).toHaveLength(5);
    expect(driverEarningsTruncationLabel(five)).toBe('Showing 3 of 5 earnings');
  });

  it('says nothing for a statement with no trips at all', () => {
    expect(driverEarningsTruncationLabel(statement({ trips: [], tripRows: [] }))).toBeNull();
  });
});

/** Sums every OTHER line's SIGNED contribution (its `amountCents`, negated
 *  when `negative`) back toward the rendered `Net payout` line — the same
 *  arithmetic a driver reading top-to-bottom would do. `net-payout` itself is
 *  excluded: it IS `payoutCents`, the target every other line reconciles to,
 *  not one more line item to add into that same total. */
function footedTotal(lines: ReturnType<typeof driverEarningsReconciliationLines>) {
  return lines
    .filter((line) => line.id !== 'net-payout')
    .reduce((total, line) => total + (line.negative ? -line.amountCents : line.amountCents), 0);
}

describe('driverEarningsReconciliationLines', () => {
  it('walks Trip pay → Deductions → Net payout back to the exact hero value', () => {
    const fixture = driverEarningsFixtureStatement();
    const lines = driverEarningsReconciliationLines(fixture);

    expect(lines).toEqual([
      { id: 'trip-pay', label: 'Earnings', amountCents: 228_000, negative: false },
      { id: 'deductions', label: 'Deductions', amountCents: 61_500, negative: true },
      { id: 'net-payout', label: 'Net payout', amountCents: 166_500, negative: false },
    ]);
    // The reconciling "Net payout" line is not a second source of truth — it
    // is the SAME field the hero renders.
    expect(lines.at(-1)?.amountCents).toBe(fixture.moneySummary.payoutCents);
  });

  it('omits the Deductions line entirely when recurring + deductions are both zero', () => {
    const noDeductions = statement({
      moneySummary: {
        ...driverEarningsFixtureStatement().moneySummary,
        recurringCents: 0,
        deductionsCents: 0,
        netPayCents: 228_000,
        payoutCents: 228_000,
      },
    });
    const lines = driverEarningsReconciliationLines(noDeductions);
    expect(lines.map((line) => line.id)).toEqual(['trip-pay', 'net-payout']);
  });

  it('combines recurring and one-off deductions into one line, not two', () => {
    const fixture = driverEarningsFixtureStatement();
    const deductionsLine = driverEarningsReconciliationLines(fixture).find(
      (line) => line.id === 'deductions'
    );
    expect(deductionsLine?.amountCents).toBe(
      fixture.moneySummary.recurringCents + fixture.moneySummary.deductionsCents
    );
  });

  /**
   * Panel round-2 (P1/P3, falsification test (a)): on the OLD code, `Trip
   * pay` rendered `loadGrossCents` (285,000) while the deductions line still
   * subtracted the driver's own recurring+deductions total — a mismatched
   * pair from two different ledgers that summed to 223,500, not the
   * 166,500 the driver actually received. This is exactly the case the old
   * degenerate fixture (tripGross === earnings) could never catch.
   */
  it('foots to the exact payout even though trip gross ≠ earnings (20% company cut)', () => {
    const fixture = driverEarningsFixtureStatement();
    expect(fixture.moneySummary.loadGrossCents).not.toBe(fixture.moneySummary.earningCents);

    const lines = driverEarningsReconciliationLines(fixture);
    expect(footedTotal(lines)).toBe(fixture.moneySummary.payoutCents);
  });

  /**
   * Panel round-2 (P2, falsification test (b)): on the OLD code there was no
   * `prior-balance` line at all — a statement carrying debt from a previous
   * period would still render `Trip pay → Deductions → Net payout` as if no
   * balance existed, and those three lines alone would foot to `netPayCents`
   * (2,000 more than the driver actually received), not `payoutCents`.
   */
  it('a nonzero prior balance produces the Prior balance line, signed, and the block still foots', () => {
    const base = driverEarningsFixtureStatement();
    const withPriorDebt = statement({
      moneySummary: {
        ...base.moneySummary,
        previousBalanceCents: -2_000,
        netPayCents: 166_500,
        payoutCents: 164_500,
      },
    });

    const lines = driverEarningsReconciliationLines(withPriorDebt);
    const priorBalanceLine = lines.find((line) => line.id === 'prior-balance');
    expect(priorBalanceLine).toEqual({
      id: 'prior-balance',
      label: 'Prior balance',
      amountCents: 2_000,
      negative: true,
    });
    expect(footedTotal(lines)).toBe(withPriorDebt.moneySummary.payoutCents);
  });

  it('omits the Prior balance line entirely when previousBalanceCents is zero (the common case)', () => {
    const fixture = driverEarningsFixtureStatement();
    expect(fixture.moneySummary.previousBalanceCents).toBe(0);
    const lines = driverEarningsReconciliationLines(fixture);
    expect(lines.map((line) => line.id)).not.toContain('prior-balance');
  });

  /**
   * The floor case: prior debt exceeds this period's earnings after
   * deductions, so the server floors the payout at zero
   * (`settleCarryForward`) and the remainder carries forward as debt. The
   * `Carried forward` line's contribution is the ADD-BACK that reconciles
   * the (negative) unfloored total down to the floored `Net payout` — see
   * the doc comment on `driverEarningsReconciliationLines`.
   */
  it('a nonzero closing balance produces the Carried forward line and the block still foots to a floored $0 payout', () => {
    const base = driverEarningsFixtureStatement();
    const shortfall = statement({
      moneySummary: {
        ...base.moneySummary,
        recurringCents: 0,
        deductionsCents: 0,
        previousBalanceCents: -230_000,
        netPayCents: 228_000,
        closingBalanceCents: -2_000,
        payoutCents: 0,
      },
    });

    const lines = driverEarningsReconciliationLines(shortfall);
    const carriedForwardLine = lines.find((line) => line.id === 'carried-forward');
    expect(carriedForwardLine).toEqual({
      id: 'carried-forward',
      label: 'Carried forward',
      amountCents: 2_000,
      negative: false,
    });
    expect(lines.at(-2)).toEqual({
      id: 'net-payout',
      label: 'Net payout',
      amountCents: 0,
      negative: false,
    });
    expect(footedTotal(lines)).toBe(shortfall.moneySummary.payoutCents);
  });

  it('omits the Carried forward line entirely when closingBalanceCents is zero (the common case)', () => {
    const fixture = driverEarningsFixtureStatement();
    expect(fixture.moneySummary.closingBalanceCents).toBe(0);
    const lines = driverEarningsReconciliationLines(fixture);
    expect(lines.map((line) => line.id)).not.toContain('carried-forward');
  });
});
