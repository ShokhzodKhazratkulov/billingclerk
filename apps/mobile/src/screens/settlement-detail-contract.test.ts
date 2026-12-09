import { describe, expect, it } from 'vitest';
import { driverEarningsFixtureStatement } from './driver-earnings-contract';
import {
  pluralizeCount,
  settlementDirectLoadRows,
  settlementPaySummaryRows,
  settlementTripRows,
} from './settlement-detail-contract';

describe('settlementPaySummaryRows', () => {
  it('always carries gross, earnings and net pay', () => {
    const rows = settlementPaySummaryRows(driverEarningsFixtureStatement());
    const ids = rows.map((row) => row.id);
    expect(ids).toContain('gross');
    expect(ids).toContain('earnings');
    expect(ids).toContain('net-pay');
  });

  it('omits COD/recurring/deductions lines that are exactly zero', () => {
    const fixture = driverEarningsFixtureStatement();
    fixture.moneySummary = { ...fixture.moneySummary, codCollectedCents: 0 };
    const rows = settlementPaySummaryRows(fixture);
    expect(rows.some((row) => row.id === 'cod')).toBe(false);
  });

  it('includes a nonzero deductions line and marks it a debit', () => {
    const rows = settlementPaySummaryRows(driverEarningsFixtureStatement());
    const deductions = rows.find((row) => row.id === 'deductions');
    expect(deductions).toBeDefined();
    expect(deductions?.debit).toBe(true);
  });

  it('puts the hairline divider on Net pay, not on the rows before it', () => {
    const rows = settlementPaySummaryRows(driverEarningsFixtureStatement());
    const netPay = rows.find((row) => row.id === 'net-pay');
    expect(netPay?.dividerBefore).toBe(true);
    expect(rows.filter((row) => row.dividerBefore).length).toBe(1);
  });

  it('only shows carry-balance rows when the statement is carry-aware', () => {
    const fixture = driverEarningsFixtureStatement();
    expect(fixture.moneySummary.carryAware).toBe(false);
    const rows = settlementPaySummaryRows(fixture);
    expect(rows.some((row) => row.id === 'previous-balance')).toBe(false);

    fixture.moneySummary = { ...fixture.moneySummary, carryAware: true };
    const carryRows = settlementPaySummaryRows(fixture);
    expect(carryRows.some((row) => row.id === 'previous-balance')).toBe(true);
    expect(carryRows.some((row) => row.id === 'closing-balance')).toBe(true);
  });

  // B2-6a: "Net pay $1,665.00" over "Payout $1,665.00" — the same figure
  // twice, both bold — used to always render both rows. When they are equal
  // there is exactly ONE strong terminal row ("Net pay" itself); a separate
  // "Payout" row only appears when a carried balance actually makes it a
  // different number.
  it('when payout equals net pay, shows a single strong terminal row named "Net pay"', () => {
    const fixture = driverEarningsFixtureStatement();
    expect(fixture.moneySummary.payoutCents).toBe(fixture.moneySummary.netPayCents);
    const rows = settlementPaySummaryRows(fixture);
    expect(rows.some((row) => row.id === 'payout')).toBe(false);
    expect(rows.filter((row) => row.strong).map((row) => row.id)).toEqual(['net-pay']);
  });

  it('when payout differs from net pay, shows both rows and only Payout is strong', () => {
    const fixture = driverEarningsFixtureStatement();
    fixture.moneySummary = {
      ...fixture.moneySummary,
      carryAware: true,
      payoutCents: fixture.moneySummary.netPayCents + 5_000,
    };
    const rows = settlementPaySummaryRows(fixture);
    const netPay = rows.find((row) => row.id === 'net-pay');
    const payout = rows.find((row) => row.id === 'payout');
    expect(netPay?.strong).toBe(false);
    expect(payout?.strong).toBe(true);
    expect(rows.filter((row) => row.strong).map((row) => row.id)).toEqual(['payout']);
  });
});

describe('settlementTripRows', () => {
  it('titles every row "Trip {tripNumber}"', () => {
    const rows = settlementTripRows(driverEarningsFixtureStatement());
    for (const row of rows) {
      expect(row.title).toMatch(/^Trip /);
    }
  });

  it('combines the loads and pay basis into one meta line, never the raw "  |  " delimiter', () => {
    const rows = settlementTripRows(driverEarningsFixtureStatement());
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.meta).not.toContain('  |  ');
      expect(row.meta).toContain(' · ');
    }
  });
});

describe('settlementDirectLoadRows', () => {
  it('is empty for the driver-earnings fixture (it carries no direct loads)', () => {
    expect(settlementDirectLoadRows(driverEarningsFixtureStatement())).toEqual([]);
  });
});

describe('pluralizeCount', () => {
  it('uses the singular for exactly one', () => {
    expect(pluralizeCount(1, 'pickup')).toBe('1 pickup');
  });

  it('uses the default plural (singular + "s") for zero and for many', () => {
    expect(pluralizeCount(0, 'pickup')).toBe('0 pickups');
    expect(pluralizeCount(2, 'pickup')).toBe('2 pickups');
    expect(pluralizeCount(3, 'delivery', 'deliveries')).toBe('3 deliveries');
  });

  it('never renders the old always-plural bug for a count of one', () => {
    expect(pluralizeCount(1, 'delivery', 'deliveries')).toBe('1 delivery');
    expect(pluralizeCount(1, 'broker')).toBe('1 broker');
  });
});
