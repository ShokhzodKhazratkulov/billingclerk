import { beforeEach, describe, expect, it } from 'vitest';
import { ptiHistoryRowSchema, ptiTodayResponseSchema } from './pti-schemas';
import {
  demoPtiHistory,
  demoPtiToday,
  recordDemoPtiSubmission,
  resetDemoPti,
} from './pti-demo-fixtures';

beforeEach(() => {
  resetDemoPti();
});

describe('demoPtiToday', () => {
  it('satisfies the real /pti/today response schema', () => {
    expect(ptiTodayResponseSchema.safeParse(demoPtiToday()).success).toBe(true);
  });
});

describe('demoPtiHistory (M-40 task 7 — "View inspection history" dead end)', () => {
  it('returns at least one row so the history screen is never empty in demo', () => {
    const rows = demoPtiHistory();
    expect(rows.length).toBeGreaterThan(0);
  });

  it('every row satisfies the real PTI history row schema', () => {
    for (const row of demoPtiHistory()) {
      expect(ptiHistoryRowSchema.safeParse(row).success).toBe(true);
    }
  });

  it('shares its equipment identity with demoPtiToday, so the two fixtures read as one fleet', () => {
    const [historyRow] = demoPtiHistory();
    const [equipmentOption] = demoPtiToday().equipmentOptions;
    expect(historyRow.truckId).toBe(equipmentOption.truckId);
    expect(historyRow.trailerId).toBe(equipmentOption.trailerId);
    expect(historyRow.tripId).toBe(equipmentOption.tripId);
  });
});

/**
 * Finding 16 (smoke 2026-09-08): a tester completed all 49 checks, signed, saw
 * "Inspection logged", tapped Done — and Today still read "49 checks · Due
 * now", because `demoPtiToday()` was a constant with no memory of the
 * submission. The demo is the only engine the Simulator matrix can drive, so a
 * fixture that cannot record the tester's own work reports the whole PTI
 * journey as unfinished.
 */
describe('a demo PTI submission changes what Today says', () => {
  it('starts from the fixture baseline: nothing done today', () => {
    expect(demoPtiToday().today.preTrip).toEqual({
      completed: false,
      inspectionId: null,
    });
    expect(demoPtiToday().today.postTrip.completed).toBe(false);
  });

  it('flips the pre-trip card the moment the submission is accepted', () => {
    recordDemoPtiSubmission('PreTrip', 'demo-pti-1', '2026-09-08T12:00:00.000Z');
    expect(demoPtiToday().today.preTrip).toEqual({
      completed: true,
      inspectionId: 'demo-pti-1',
    });
    // And only the one that was submitted.
    expect(demoPtiToday().today.postTrip.completed).toBe(false);
    // The response still has to be something the real screen can parse.
    expect(ptiTodayResponseSchema.safeParse(demoPtiToday()).success).toBe(true);
  });

  it('adds the submission to history, newest first, still schema-valid', () => {
    recordDemoPtiSubmission('PreTrip', 'demo-pti-1', '2026-09-08T08:00:00.000Z');
    recordDemoPtiSubmission('PostTrip', 'demo-pti-2', '2026-09-08T19:00:00.000Z');
    const rows = demoPtiHistory();
    expect(rows.map((row) => row.id).slice(0, 2)).toEqual([
      'demo-pti-2',
      'demo-pti-1',
    ]);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(ptiHistoryRowSchema.safeParse(row).success, row.id).toBe(true);
    }
  });

  it('resets with the process, exactly like the demo load overrides', () => {
    recordDemoPtiSubmission('PreTrip', 'demo-pti-1');
    resetDemoPti();
    expect(demoPtiToday().today.preTrip.completed).toBe(false);
    expect(demoPtiHistory()).toHaveLength(1);
  });
});
