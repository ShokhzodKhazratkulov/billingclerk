/**
 * The wave-5 lifecycle writes (D-2026-0910-1/2/3): the automatic discard of an
 * EMPTY abandoned draft, the driver's own "Start over" and "Continue as
 * today's inspection", the shift-day re-stamp on an empty resume, and the one
 * rule every writer now shares — a deleted draft is never re-created from a
 * caller's stale copy. Same harness as `pti-repository.test.ts` (split at the
 * 600-line ceiling).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  copies: [] as { source: string; destination: string }[],
  deleted: [] as string[],
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => nativeState.values[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;

    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }

    create() {}
    delete() {
      this.exists = false;
      nativeState.deleted.push(this.uri);
    }
  }

  class File {
    uri: string;
    exists = true;

    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }

    async copy(destination: File) {
      nativeState.copies.push({ source: this.uri, destination: destination.uri });
    }

    delete() {
      this.exists = false;
      nativeState.deleted.push(this.uri);
    }
  }

  return {
    Directory,
    File,
    Paths: { document: { uri: 'file:///documents/' } },
  };
});

const {
  activeDraft,
  discardAbandonedPtiDraft,
  enqueuePtiPhoto,
  listDraftCommands,
  queuePtiSubmission,
  recordDraftZoneTiming,
  removePtiPhoto,
  restampPtiDraftShiftDay,
  saveDraftAnswer,
  saveDraftAnswers,
  saveDraftFields,
  saveDraftPriorReview,
  stagePtiSignature,
  startDraft,
  startOverStalePtiDraft,
} = await import('./pti-repository');

beforeEach(() => {
  nativeState.values = {};
  nativeState.copies = [];
  nativeState.deleted = [];
});

describe('discardAbandonedPtiDraft — an unsigned draft from a past shift day (D-2026-0910-1)', () => {
  const RIG = {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: '3 + 3',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  };
  const judged = (draft: { shiftDate: string | null; startedAt: string; updatedAt: string }) => ({
    shiftDate: draft.shiftDate,
    startedAt: draft.startedAt,
    updatedAt: draft.updatedAt,
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('deletes the EMPTY draft the caller judged, with its evidence directory', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    expect(await discardAbandonedPtiDraft('PreTrip', judged(draft))).toBe(true);
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
    expect(nativeState.deleted.some((uri) => uri.includes('/pti-evidence-v2/PreTrip/'))).toBe(true);
  });

  it('REFUSES a draft that holds work even when the judged identity matches (review finding 1)', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/tire.jpg');
    expect(await discardAbandonedPtiDraft('PreTrip', judged(withPhoto))).toBe(false);
    expect(await activeDraft('PreTrip')).not.toBeNull();
    expect(await listDraftCommands('PreTrip')).toHaveLength(1);
    expect(nativeState.deleted.some((uri) => uri.includes('/pti-evidence-v2/PreTrip/'))).toBe(false);

    const signed = await stagePtiSignature(withPhoto, 'file:///tmp/sig.png');
    expect(await discardAbandonedPtiDraft('PreTrip', judged(signed))).toBe(false);
    expect((await activeDraft('PreTrip'))?.signatureUri).not.toBeNull();
  });

  it('refuses a draft touched after it was judged — the answer given in between survives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-09T23:35:09.597Z'));
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const stale = judged(draft);
    vi.setSystemTime(new Date('2026-09-10T11:02:00.000Z'));
    await saveDraftAnswer(draft, 'exterior', 'tires', {
      result: 'Fail',
      note: 'cut sidewall',
      severity: 'OutOfService',
    });
    expect(await discardAbandonedPtiDraft('PreTrip', stale)).toBe(false);
    const kept = await activeDraft('PreTrip');
    expect(kept).not.toBeNull();
    expect(Object.keys(kept!.answers)).toContain('exterior::tires');
  });

  it('refuses a signed draft — a queued DVIR is the reconcile’s to retire', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    expect(await discardAbandonedPtiDraft('PreTrip', judged(queued))).toBe(false);
    expect((await activeDraft('PreTrip'))?.completedAt).not.toBeNull();
  });

  it('refuses when the key now holds a different draft', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    expect(
      await discardAbandonedPtiDraft('PreTrip', {
        ...judged(draft),
        startedAt: '2026-09-08T00:00:00.000Z',
      })
    ).toBe(false);
    expect(await activeDraft('PreTrip')).not.toBeNull();
  });

  it('is a no-op on an absent key', async () => {
    expect(
      await discardAbandonedPtiDraft('PostTrip', {
        shiftDate: '2026-09-09',
        startedAt: '2026-09-09T00:00:00.000Z',
        updatedAt: '2026-09-09T00:00:00.000Z',
      })
    ).toBe(false);
  });

  it('lets the next startDraft mint a fresh draft under the new shift day', async () => {
    const stale = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    expect(await discardAbandonedPtiDraft('PreTrip', judged(stale))).toBe(true);
    const fresh = await startDraft('PreTrip', 'template-1', 'mut-2', {
      ...RIG,
      shiftDate: '2026-09-10',
    });
    expect(fresh.clientMutationId).toBe('mut-2');
    expect(fresh.shiftDate).toBe('2026-09-10');
    expect(fresh.answers).toEqual({});
  });
});

describe('recordDraftZoneTiming', () => {
  const RIG = {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: '3 + 3',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  };

  it('records a timing on a live draft', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const timed = await recordDraftZoneTiming(draft, 'cab', 'entered');
    expect(timed.zoneTimings).not.toEqual([]);
    expect((await activeDraft('PreTrip'))?.zoneTimings).toEqual(timed.zoneTimings);
  });

  it('never resurrects a draft that has been deleted', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    expect(
      await discardAbandonedPtiDraft('PreTrip', {
        shiftDate: draft.shiftDate,
        startedAt: draft.startedAt,
        updatedAt: draft.updatedAt,
      })
    ).toBe(true);
    const returned = await recordDraftZoneTiming(draft, 'cab', 'entered');
    expect(returned).toBe(draft);
    expect(await activeDraft('PreTrip')).toBeNull();
  });
});

describe('startOverStalePtiDraft — the driver’s own "Start over" (D-2026-0910-3)', () => {
  const RIG = {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: '3 + 3',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  };

  it('deletes an unsigned draft WITH its work, commands and evidence — the one path that may', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/tire.jpg');
    await saveDraftAnswer(withPhoto, 'exterior', 'tires', {
      result: 'Fail',
      note: 'cut sidewall',
      severity: 'OutOfService',
    });
    expect(await startOverStalePtiDraft('PreTrip')).toBe(true);
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
    expect(nativeState.deleted.some((uri) => uri.includes('/pti-evidence-v2/PreTrip/'))).toBe(true);
  });

  it('refuses a signed draft and an absent key', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    expect(await startOverStalePtiDraft('PreTrip')).toBe(false);
    expect(await activeDraft('PreTrip')).not.toBeNull();
    expect(await startOverStalePtiDraft('PostTrip')).toBe(false);
  });
});

describe('restampPtiDraftShiftDay — the driver’s "Continue as today’s inspection"', () => {
  const RIG = {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: '3 + 3',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  };

  it('re-dates the draft, keeps answers and photos, clears the signature and prior review that named the old day', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/tire.jpg');
    const answered = await saveDraftAnswer(withPhoto, 'exterior', 'tires', {
      result: 'Pass',
      note: null,
      severity: null,
    });
    const reviewed = await saveDraftPriorReview(
      answered,
      { inspectionId: 'prior-1', dispositions: [] },
      answered.answers
    );
    const signed = await stagePtiSignature(reviewed, 'file:///tmp/sig.png');
    const oldSignature = signed.signatureUri;
    expect(oldSignature).not.toBeNull();

    const next = await restampPtiDraftShiftDay('PreTrip', {
      shiftDate: '2026-09-10',
      timeZone: 'America/Chicago',
    });
    expect(next).not.toBeNull();
    expect(next!.shiftDate).toBe('2026-09-10');
    expect(next!.timeZone).toBe('America/Chicago');
    expect(next!.signatureUri).toBeNull();
    expect(next!.priorReview).toBeNull();
    expect(Object.keys(next!.answers)).toContain('exterior::tires');
    expect(next!.photos).toHaveLength(1);
    expect(next!.startedAt).toBe(draft.startedAt);
    expect(next!.clientMutationId).toBe('mut-1');
    expect(nativeState.deleted).toContain(oldSignature);
    expect((await activeDraft('PreTrip'))?.shiftDate).toBe('2026-09-10');
  });

  it('refuses a signed draft and an absent key', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    expect(
      await restampPtiDraftShiftDay('PreTrip', { shiftDate: '2026-09-10', timeZone: 'UTC' })
    ).toBeNull();
    expect((await activeDraft('PreTrip'))?.shiftDate).toBe('2026-09-09');
    expect(
      await restampPtiDraftShiftDay('PostTrip', { shiftDate: '2026-09-10', timeZone: 'UTC' })
    ).toBeNull();
  });
});

describe('startDraft on an existing draft whose shift day moved on', () => {
  const RIG = {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: '3 + 3',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  };

  it('re-dates an EMPTY unsigned draft to the shift day the equipment is chosen on', async () => {
    const stale = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    const resumed = await startDraft('PreTrip', 'template-1', 'mut-2', {
      ...RIG,
      shiftDate: '2026-09-10',
    });
    expect(resumed.clientMutationId).toBe('mut-1');
    expect(resumed.startedAt).toBe(stale.startedAt);
    expect(resumed.shiftDate).toBe('2026-09-10');
  });

  it('keeps the day of a draft that holds work — that is the driver’s decision, not this function’s', async () => {
    const stale = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    await saveDraftAnswer(stale, 'exterior', 'tires', { result: 'Pass', note: null, severity: null });
    const resumed = await startDraft('PreTrip', 'template-1', 'mut-2', {
      ...RIG,
      shiftDate: '2026-09-10',
    });
    expect(resumed.shiftDate).toBe('2026-09-09');
    expect(Object.keys(resumed.answers)).toContain('exterior::tires');
  });
});

describe('no writer resurrects a deleted draft (review finding 2, C-86)', () => {
  const RIG = {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: '3 + 3',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  };
  async function deletedDraft() {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1', RIG);
    expect(await startOverStalePtiDraft('PreTrip')).toBe(true);
    expect(await activeDraft('PreTrip')).toBeNull();
    return draft;
  }
  const answer = { result: 'Pass' as const, note: null, severity: null };

  it('stale metadata writers write nothing and photo removal refuses a deleted draft', async () => {
    const stale = await deletedDraft();
    expect(await saveDraftAnswer(stale, 'exterior', 'tires', answer)).toBe(stale);
    expect(await saveDraftAnswers(stale, { 'exterior::tires': answer })).toBe(stale);
    expect(await saveDraftFields(stale, { odometer: 5 })).toBe(stale);
    expect(
      await saveDraftPriorReview(stale, { inspectionId: 'prior-1', dispositions: [] }, {})
    ).toBe(stale);
    await expect(removePtiPhoto(stale, 'nope')).rejects.toThrow(/no longer on this phone/);
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
  });

  it('stagePtiSignature and enqueuePtiPhoto return the stale copy, write nothing, and remove the file they copied', async () => {
    const stale = await deletedDraft();
    const before = nativeState.deleted.length;
    expect(await stagePtiSignature(stale, 'file:///tmp/sig.png')).toBe(stale);
    expect(await enqueuePtiPhoto(stale, 'exterior', 'tires', 'file:///tmp/tire.jpg')).toBe(stale);
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
    // Both durable copies were made and then unlinked again.
    expect(nativeState.deleted.length).toBe(before + 2);
  });

  it('queuePtiSubmission REFUSES: the submit edge never mints a record from a stale copy', async () => {
    const stale = await deletedDraft();
    await expect(queuePtiSubmission(stale, null)).rejects.toThrow(
      /no longer on this phone/
    );
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
  });
});
