import { describe, expect, it } from 'vitest';
import { validPtiClock } from './pti-clock';

describe('PTI actual clock authority', () => {
  const receivedAt = new Date('2026-09-12T05:00:00Z');
  const base = { startedAt: new Date('2026-09-11T18:00:00Z'), completedAt: new Date('2026-09-11T18:10:00Z'), clientSignedAt: new Date('2026-09-11T18:10:00Z') };
  it('preserves a previous carrier-day report signed offline', () => expect(validPtiClock(base, receivedAt, 'America/New_York')).toBe(true));
  it('rejects tomorrow and stale actual completion regardless of any display-day override', () => {
    expect(validPtiClock({ ...base, completedAt: new Date('2026-09-13T18:10:00Z') }, receivedAt, 'America/New_York')).toBe(false);
    expect(validPtiClock({ ...base, startedAt: new Date('2026-09-09T18:00:00Z'), completedAt: new Date('2026-09-09T18:10:00Z'), clientSignedAt: null }, receivedAt, 'America/New_York')).toBe(false);
  });
  it('does not let a current GPS signature authenticate completion on a different day', () => expect(validPtiClock({ ...base, clientSignedAt: receivedAt }, receivedAt, 'America/New_York')).toBe(false));
});
