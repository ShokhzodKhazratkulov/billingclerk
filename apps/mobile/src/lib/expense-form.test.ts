import { describe, expect, it } from 'vitest';
import { addDaysUTC, toDayStringUTC } from '@billingclerk/shared/date-utils';
import {
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_NOTE,
  emptyDraft,
  expenseDayIssue,
  isCalendarDay,
  newExpenseRequestId,
  parseExpenseAmountCents,
  todayLocalDay,
} from './expense-form';

describe('parseExpenseAmountCents', () => {
  it('parses plain dollar text to integer cents', () => {
    expect(parseExpenseAmountCents('125.50')).toBe(12550);
    expect(parseExpenseAmountCents('125')).toBe(12500);
    expect(parseExpenseAmountCents('.5')).toBe(50);
    expect(parseExpenseAmountCents('$ 1250.00')).toBe(125000);
  });

  it('reads a locale decimal comma as the decimal separator', () => {
    // A ru/uz/de keyboard's decimal-pad types ',' — parseAppliedCents read
    // these as thousands separators and turned "125,50" into $12,550.00.
    expect(parseExpenseAmountCents('125,50')).toBe(12550);
    expect(parseExpenseAmountCents('0,99')).toBe(99);
    expect(parseExpenseAmountCents('1,5')).toBe(150);
  });

  it('refuses ambiguous or over-precise money text instead of guessing', () => {
    // "1,234" is 1234 on a US keyboard and 1.234 on a European one — refuse.
    expect(parseExpenseAmountCents('1,234')).toBeNaN();
    expect(parseExpenseAmountCents('1,234.56')).toBeNaN();
    expect(parseExpenseAmountCents('125.999')).toBeNaN();
    expect(parseExpenseAmountCents('twelve')).toBeNaN();
    expect(parseExpenseAmountCents('')).toBeNaN();
    expect(parseExpenseAmountCents('12-15')).toBeNaN();
  });
});

describe('isCalendarDay', () => {
  it('accepts real calendar days', () => {
    expect(isCalendarDay('2026-08-05')).toBe(true);
    expect(isCalendarDay('2024-02-29')).toBe(true);
  });

  it('rejects impossible days the regex alone would pass', () => {
    // Date.UTC would silently roll these forward; the round-trip refuses.
    expect(isCalendarDay('2026-02-31')).toBe(false);
    expect(isCalendarDay('2026-13-01')).toBe(false);
    expect(isCalendarDay('2025-02-29')).toBe(false);
  });

  it('rejects non-day-grain garbage', () => {
    expect(isCalendarDay('2026-08-05T10:00:00Z')).toBe(false);
    expect(isCalendarDay('yesterday')).toBe(false);
    expect(isCalendarDay('')).toBe(false);
  });
});

describe('expenseDayIssue', () => {
  // Mirrors the server's [today − 730d, today + 1d] window so a bad date gets
  // an inline error instead of a 400 round-trip. The server suite pins the
  // same numbers on its side.
  it('accepts the same window the server accepts', () => {
    expect(expenseDayIssue(todayLocalDay())).toBeNull();
    expect(expenseDayIssue(toDayStringUTC(new Date()))).toBeNull();
    expect(expenseDayIssue(toDayStringUTC(addDaysUTC(new Date(), 1)))).toBeNull();
    expect(
      expenseDayIssue(toDayStringUTC(addDaysUTC(new Date(), -730)))
    ).toBeNull();
  });

  it('names each failure the way the field reports it', () => {
    expect(expenseDayIssue('2026-02-31')).toBe('format');
    expect(expenseDayIssue('yesterday')).toBe('format');
    expect(expenseDayIssue(toDayStringUTC(addDaysUTC(new Date(), 3)))).toBe(
      'future'
    );
    expect(expenseDayIssue(toDayStringUTC(addDaysUTC(new Date(), -731)))).toBe(
      'too-old'
    );
  });
});

describe('server-pinned literals', () => {
  it('pins the same ceiling the server schema enforces', () => {
    // The server's mobileExpenseSubmitSchema caps amountCents at this literal
    // ($1,000,000). Its own test pins the number on that side; if either
    // literal moves alone, one of the two suites fails.
    expect(MAX_EXPENSE_CENTS).toBe(1_000_000_00);
  });

  it('pins the same note cap the server schema enforces', () => {
    expect(MAX_EXPENSE_NOTE).toBe(500);
  });
});

describe('newExpenseRequestId', () => {
  it('always satisfies the server requestId schema', () => {
    // Server: 8-128 chars of [A-Za-z0-9._:-].
    for (let i = 0; i < 50; i += 1) {
      const id = newExpenseRequestId();
      expect(id).toMatch(/^[A-Za-z0-9._:-]+$/);
      expect(id.length).toBeGreaterThanOrEqual(8);
      expect(id.length).toBeLessThanOrEqual(128);
    }
  });

  it('never repeats across attempts', () => {
    const ids = new Set(Array.from({ length: 100 }, () => newExpenseRequestId()));
    expect(ids.size).toBe(100);
  });
});

describe('emptyDraft', () => {
  it("starts on the phone's local today with a blank amount", () => {
    const draft = emptyDraft();
    expect(draft).toEqual({
      category: 'fuel',
      amountText: '',
      dateText: todayLocalDay(),
      note: '',
    });
    expect(isCalendarDay(draft.dateText)).toBe(true);
    // The local day always sits inside the server's acceptance window.
    expect(expenseDayIssue(draft.dateText)).toBeNull();
  });
});
