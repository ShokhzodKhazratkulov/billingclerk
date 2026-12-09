import { describe, expect, it } from 'vitest';
import {
  PTI_ABANDONED_AFTER_MS,
  PTI_ACKNOWLEDGEMENT_SETTLE_MS,
  isAbandonedPtiDraft,
  judgePtiDraftShiftDay,
  ptiDraftHoldsWork,
  shouldAutoStartPtiDraft,
  type PtiAutoStartInput,
  type PtiDraftLifetimeSlice,
} from './pti-draft-lifetime';

/**
 * Every rule, tested with the timestamps the device actually produced on
 * 2026-09-10 (D-2026-0910-1 / D-2026-0910-2) and the sequences the
 * adversarial review of the first cut wrote down (D-2026-0910-3). No store,
 * no renderer.
 */

// The morning's measured instants: the pre-trip was acknowledged at
// 11:05:06.527Z; the `today` answer in hand had been fetched at 11:05:05.112Z
// (its refetch resolved ~1.4 s after the POST); the phantom draft was minted
// 23 ms after the acknowledgement.
const ACKNOWLEDGED_AT = '2026-09-10T11:05:06.527Z';
const ACK_MS = Date.parse(ACKNOWLEDGED_AT);
const TODAY_BEFORE_ACK = Date.parse('2026-09-10T11:05:05.800Z');
const TODAY_AFTER_ACK = Date.parse('2026-09-10T11:05:06.535Z');
const RIGHT_AFTER = ACK_MS + 23;

const READY: PtiAutoStartInput = {
  focused: true,
  hydrated: true,
  hasDraft: false,
  alreadyCompletedOnServer: false,
  equipmentOptionCount: 1,
  todayFetchedAt: TODAY_AFTER_ACK,
  todayFromCache: false,
  lastAcknowledgedAt: ACKNOWLEDGED_AT,
  now: RIGHT_AFTER,
};

describe('shouldAutoStartPtiDraft', () => {
  it('mints for a focused entry screen: one rig, no draft, nothing on file, a LIVE answer newer than the acknowledgement', () => {
    expect(shouldAutoStartPtiDraft(READY)).toBe(true);
  });

  it('THE PHANTOM (D-2026-0910-2): refuses while the screen is not the one on top', () => {
    // The walk screen under review → sign → success, the instant the
    // acknowledged draft was retired: no draft, one rig, stale truth.
    expect(
      shouldAutoStartPtiDraft({ ...READY, focused: false, todayFetchedAt: TODAY_BEFORE_ACK })
    ).toBe(false);
    // Even with fresh truth in hand, a covered screen mints nothing.
    expect(shouldAutoStartPtiDraft({ ...READY, focused: false })).toBe(false);
  });

  it('refuses, right after an acknowledgement, a server answer fetched before it', () => {
    expect(shouldAutoStartPtiDraft({ ...READY, todayFetchedAt: TODAY_BEFORE_ACK })).toBe(false);
    // Same instant is still "cannot know about it".
    expect(shouldAutoStartPtiDraft({ ...READY, todayFetchedAt: ACK_MS })).toBe(false);
    // One millisecond later, it can.
    expect(shouldAutoStartPtiDraft({ ...READY, todayFetchedAt: ACK_MS + 1 })).toBe(true);
  });

  it('refuses, right after an acknowledgement, a CACHED answer whatever its stamp (review finding 3)', () => {
    // `cachedApiRequest` resolves with the offline snapshot and react-query
    // stamps it with the current time: the stamp proves nothing.
    expect(
      shouldAutoStartPtiDraft({ ...READY, todayFromCache: true, todayFetchedAt: ACK_MS + 500 })
    ).toBe(false);
    expect(
      shouldAutoStartPtiDraft({ ...READY, todayFromCache: null, todayFetchedAt: ACK_MS + 500 })
    ).toBe(false);
  });

  it('stops distrusting once the acknowledgement has settled — an offline driver is not held hostage by a stamp that never expires', () => {
    const later = ACK_MS + PTI_ACKNOWLEDGEMENT_SETTLE_MS;
    expect(
      shouldAutoStartPtiDraft({
        ...READY,
        now: later,
        todayFromCache: true,
        todayFetchedAt: TODAY_BEFORE_ACK,
      })
    ).toBe(true);
    // One millisecond inside the window it still refuses.
    expect(
      shouldAutoStartPtiDraft({
        ...READY,
        now: later - 1,
        todayFromCache: true,
        todayFetchedAt: TODAY_BEFORE_ACK,
      })
    ).toBe(false);
  });

  it('does not hold up a phone that has never had an acknowledgement', () => {
    expect(
      shouldAutoStartPtiDraft({
        ...READY,
        lastAcknowledgedAt: null,
        todayFetchedAt: 0,
        todayFromCache: true,
      })
    ).toBe(true);
  });

  it('an unparseable acknowledgement stamp does not block the driver', () => {
    expect(
      shouldAutoStartPtiDraft({ ...READY, lastAcknowledgedAt: 'not a date', todayFetchedAt: 0 })
    ).toBe(true);
  });

  it('keeps every gate that was already there', () => {
    expect(shouldAutoStartPtiDraft({ ...READY, hydrated: false })).toBe(false);
    expect(shouldAutoStartPtiDraft({ ...READY, hasDraft: true })).toBe(false);
    expect(shouldAutoStartPtiDraft({ ...READY, alreadyCompletedOnServer: true })).toBe(false);
    expect(shouldAutoStartPtiDraft({ ...READY, equipmentOptionCount: 0 })).toBe(false);
    expect(shouldAutoStartPtiDraft({ ...READY, equipmentOptionCount: 2 })).toBe(false);
  });
});

// The phantom exactly as the device held it the next morning.
const PHANTOM: PtiDraftLifetimeSlice = {
  completedAt: null,
  retiredAt: null,
  shiftDate: '2026-09-09',
  startedAt: '2026-09-09T23:35:09.597Z',
  updatedAt: '2026-09-09T23:35:09.640Z',
  answers: {},
  photos: [],
  signatureUri: null,
  priorReview: null,
  odometer: null,
};
// The review's sequence A: 25 answers and three photos, then four hours in a
// pocket at the shipper.
const HALF_WALKED: PtiDraftLifetimeSlice = {
  ...PHANTOM,
  startedAt: '2026-09-09T22:50:00.000Z',
  updatedAt: '2026-09-09T23:05:00.000Z',
  answers: { 'cab::brakes': { result: 'Pass' }, 'cab::horn': { result: 'Fail' } },
  photos: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
};
const LIVE_TODAY = { shiftDate: '2026-09-10', fromCache: false };
// The moment the walk was opened on the 10th.
const NOW = new Date('2026-09-10T11:02:00.000Z');

describe('ptiDraftHoldsWork', () => {
  it('is false for the phantom and true for anything the driver put in', () => {
    expect(ptiDraftHoldsWork(PHANTOM)).toBe(false);
    expect(ptiDraftHoldsWork({ ...PHANTOM, answers: { 'cab::horn': { result: 'Pass' } } })).toBe(true);
    expect(ptiDraftHoldsWork({ ...PHANTOM, photos: [{ id: 'p1' }] })).toBe(true);
    expect(ptiDraftHoldsWork({ ...PHANTOM, signatureUri: 'file:///sig.png' })).toBe(true);
    expect(ptiDraftHoldsWork({ ...PHANTOM, priorReview: { inspectionId: 'x', dispositions: [] } })).toBe(true);
    expect(ptiDraftHoldsWork({ ...PHANTOM, odometer: 123457 })).toBe(true);
  });
});

describe('judgePtiDraftShiftDay', () => {
  it('THE MEASURED CASE (D-2026-0910-1): yesterday’s phantom, untouched for eleven hours, is abandoned', () => {
    expect(judgePtiDraftShiftDay({ draft: PHANTOM, today: LIVE_TODAY, now: NOW })).toBe('abandoned');
    expect(isAbandonedPtiDraft({ draft: PHANTOM, today: LIVE_TODAY, now: NOW })).toBe(true);
  });

  it('REVIEW SEQUENCE A (D-2026-0910-3): a half-walked inspection is STALE, never abandoned — the driver decides', () => {
    const at0320 = new Date('2026-09-10T07:20:00.000Z');
    expect(judgePtiDraftShiftDay({ draft: HALF_WALKED, today: LIVE_TODAY, now: at0320 })).toBe('stale');
    expect(isAbandonedPtiDraft({ draft: HALF_WALKED, today: LIVE_TODAY, now: at0320 })).toBe(false);
  });

  it('a staged signature alone is work: a draft signed but not yet submitted is stale, not abandoned', () => {
    const signed = { ...PHANTOM, signatureUri: 'file:///documents/pti-evidence/PreTrip/signature-1.png' };
    expect(judgePtiDraftShiftDay({ draft: signed, today: LIVE_TODAY, now: NOW })).toBe('stale');
  });

  it('the graveyard walk is RECENT: its shift day has passed but it was touched a minute ago', () => {
    const graveyard = {
      ...HALF_WALKED,
      startedAt: '2026-09-09T23:50:00.000Z',
      updatedAt: '2026-09-10T00:09:00.000Z',
    };
    const justAfterMidnight = new Date('2026-09-10T00:10:00.000Z');
    expect(
      judgePtiDraftShiftDay({ draft: graveyard, today: LIVE_TODAY, now: justAfterMidnight })
    ).toBe('recent');
  });

  it('turns from recent exactly at the bound, not before', () => {
    const touched = Date.parse(PHANTOM.updatedAt);
    expect(
      judgePtiDraftShiftDay({
        draft: PHANTOM,
        today: LIVE_TODAY,
        now: new Date(touched + PTI_ABANDONED_AFTER_MS - 1),
      })
    ).toBe('recent');
    expect(
      judgePtiDraftShiftDay({
        draft: PHANTOM,
        today: LIVE_TODAY,
        now: new Date(touched + PTI_ABANDONED_AFTER_MS),
      })
    ).toBe('abandoned');
  });

  it('never judges against a cached or absent server answer', () => {
    expect(
      judgePtiDraftShiftDay({ draft: PHANTOM, today: { ...LIVE_TODAY, fromCache: true }, now: NOW })
    ).toBe('current');
    expect(
      judgePtiDraftShiftDay({ draft: PHANTOM, today: { ...LIVE_TODAY, fromCache: null }, now: NOW })
    ).toBe('current');
    expect(judgePtiDraftShiftDay({ draft: PHANTOM, today: null, now: NOW })).toBe('current');
  });

  it('never touches a signed or retired draft — those are the reconcile’s', () => {
    expect(
      judgePtiDraftShiftDay({
        draft: { ...HALF_WALKED, completedAt: '2026-09-09T23:40:00.000Z' },
        today: LIVE_TODAY,
        now: NOW,
      })
    ).toBe('current');
    expect(
      judgePtiDraftShiftDay({
        draft: { ...PHANTOM, retiredAt: '2026-09-09T23:40:00.000Z' },
        today: LIVE_TODAY,
        now: NOW,
      })
    ).toBe('current');
  });

  it('a draft for the current shift day is work in progress however old', () => {
    expect(
      judgePtiDraftShiftDay({
        draft: { ...HALF_WALKED, shiftDate: '2026-09-10', updatedAt: '2026-09-10T00:00:00.000Z' },
        today: LIVE_TODAY,
        now: new Date('2026-09-10T23:00:00.000Z'),
      })
    ).toBe('current');
  });

  it('a draft with no shift day is left alone', () => {
    expect(
      judgePtiDraftShiftDay({ draft: { ...PHANTOM, shiftDate: null }, today: LIVE_TODAY, now: NOW })
    ).toBe('current');
  });

  it('falls back to startedAt when updatedAt is empty, and keeps the draft when neither parses', () => {
    expect(
      judgePtiDraftShiftDay({ draft: { ...PHANTOM, updatedAt: '' }, today: LIVE_TODAY, now: NOW })
    ).toBe('abandoned');
    expect(
      judgePtiDraftShiftDay({
        draft: { ...PHANTOM, updatedAt: 'garbage', startedAt: 'garbage' },
        today: LIVE_TODAY,
        now: NOW,
      })
    ).toBe('current');
  });
});
