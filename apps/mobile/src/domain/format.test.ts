import { describe, expect, it } from 'vitest';
import {
  cents,
  formatDateUTC,
  formatLongLocalDate,
  formatMoneyExact,
} from './format';

describe('canonical mobile finance formatting', () => {
  it('preserves every settlement cent', () => {
    expect(formatMoneyExact(cents(41_111))).toBe('$411.11');
    expect(formatMoneyExact(cents(62_550))).toBe('$625.50');
  });

  it('renders statement date-days in UTC', () => {
    expect(formatDateUTC('2026-07-21T00:00:00.000Z')).toBe('Jul 21');
    expect(formatDateUTC(null, 'Unavailable')).toBe('Unavailable');
  });

  it('rejects fractional cents before display', () => {
    expect(() => cents(41_111.5)).toThrow('Money must be integer cents.');
  });
});

describe('formatLongLocalDate', () => {
  it('spells out the weekday and month in local time, e.g. "Tuesday, September 8"', () => {
    // Noon local avoids any tz rollover ambiguity a day boundary could create.
    expect(formatLongLocalDate(new Date(2026, 8, 8, 12))).toBe('Tuesday, September 8');
    expect(formatLongLocalDate(new Date(2026, 0, 1, 12))).toBe('Thursday, January 1');
  });

  it('defaults to the current local date when none is given', () => {
    expect(formatLongLocalDate()).toBe(formatLongLocalDate(new Date()));
  });
});
