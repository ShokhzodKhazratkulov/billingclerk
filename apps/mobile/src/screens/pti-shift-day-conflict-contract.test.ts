import { describe, expect, it } from 'vitest';
import {
  describePtiDraftWork,
  ptiShiftDayConflictCopy,
} from './pti-shift-day-conflict-contract';

const day = (shiftDate: string) =>
  ({ '2026-09-09': 'Sep 9', '2026-09-10': 'Sep 10' })[shiftDate] ?? shiftDate;

const CONFLICT = {
  draftShiftDate: '2026-09-09',
  todayShiftDate: '2026-09-10',
  answers: 2,
  photos: 3,
  signed: true,
};

describe('ptiShiftDayConflictCopy', () => {
  const copy = ptiShiftDayConflictCopy(CONFLICT, day);

  it('names both days so the driver knows what they are deciding', () => {
    expect(copy.title).toBe('Started Sep 9');
    expect(copy.detail).toContain('started Sep 9');
    expect(copy.detail).toContain('Today is Sep 10');
  });

  it('says the work is kept AND that the signature is redone on continue', () => {
    expect(copy.detail).toContain("Continue it as today's inspection");
    expect(copy.detail).toContain('sign it again');
    expect(copy.continueLabel).toBe("Continue as today's inspection");
  });

  it('offers start over as the second, plain option — and confirms it by naming what goes', () => {
    expect(copy.startOverLabel).toBe('Start over');
    expect(copy.confirmTitle).toBe('Start over?');
    expect(copy.confirmDetail).toBe(
      'Deletes 2 answers, 3 photos and your signature from Sep 9. This cannot be undone.'
    );
    expect(copy.confirmLabel).toBe('Delete and start over');
    expect(copy.keepLabel).toBe('Keep it');
  });

  it('formats through the caller, never its own date code', () => {
    const raw = ptiShiftDayConflictCopy(CONFLICT, (value) => `<${value}>`);
    expect(raw.title).toBe('Started <2026-09-09>');
  });
});

describe('describePtiDraftWork', () => {
  it('is a plain series over whatever the draft holds, singular where singular', () => {
    expect(describePtiDraftWork({ answers: 1, photos: 0, signed: false })).toBe('1 answer');
    expect(describePtiDraftWork({ answers: 0, photos: 1, signed: false })).toBe('1 photo');
    expect(describePtiDraftWork({ answers: 0, photos: 0, signed: true })).toBe('your signature');
    expect(describePtiDraftWork({ answers: 19, photos: 2, signed: false })).toBe(
      '19 answers and 2 photos'
    );
    expect(describePtiDraftWork({ answers: 1, photos: 1, signed: true })).toBe(
      '1 answer, 1 photo and your signature'
    );
  });

  it('never produces an empty sentence', () => {
    expect(describePtiDraftWork({ answers: 0, photos: 0, signed: false })).toBe(
      'this inspection'
    );
  });
});
