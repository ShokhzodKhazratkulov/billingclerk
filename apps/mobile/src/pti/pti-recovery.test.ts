import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { bindActorScope } from '@/lib/actor-scope';

/**
 * THE PTI TOMBSTONE, and every way out of it (C-72, D-2026-0908-32).
 *
 * The owner's report — "it got stuck after the first PTI session and never
 * worked again, I still see the stale view" — is the observable end of one
 * mechanism: the submit takes a 4xx, `blocked` is terminal, nothing re-queues
 * it, nothing garbage-collects it, and the checklist redirects around it
 * forever. These are the durable-store proofs that each of those is now false.
 * They drive the real store and the real sync loop; only the network and the
 * native file/kv layers are doubles.
 */

const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  online: true,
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
    async copy() {}
    delete() {
      this.exists = false;
      nativeState.deleted.push(this.uri);
    }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///documents/' } } };
});

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: nativeState.online,
    isInternetReachable: nativeState.online,
  })),
}));

const submitPti = vi.fn();
const uploadPtiPhoto = vi.fn();
vi.mock('./pti-transport', () => ({
  submitPti: (...args: unknown[]) => submitPti(...args),
  uploadPtiPhoto: (...args: unknown[]) => uploadPtiPhoto(...args),
}));

const {
  activeDraft,
  discardRefusedDraft,
  listAllPtiDrafts,
  enqueuePtiPhoto,
  listDraftCommands,
  loadDraftByKey,
  loadDraftForSync,
  pendingDraftKeys,
  queuePtiSubmission,
  resumePtiAuthenticationCommands,
  saveDraftAnswer,
  stagePtiSignature,
  startDraft,
} = await import('./pti-repository');
const { isUnsentPtiCommand } = await import('./pti-store');
const { syncPtiDraft } = await import('./pti-sync');
const { collectRetiredPtiDrafts, ptiTodayTruthKey, reconcilePtiAgainstToday } =
  await import('./pti-recovery');

const SHIFT_DATE = '2026-09-08';
const template = {
  id: 'template-1',
  equipmentType: 'car-hauler',
  name: 'Standard pre-trip',
  version: 1,
  sections: [
    {
      key: 'exterior',
      label: 'Exterior',
      items: [{ key: 'tires', label: 'Tires', critical: false }],
    },
  ],
};
const lookup = (id: string) => (id === template.id ? template : null);

const today = (overrides: Partial<{ shiftDate: string; preTripCompleted: boolean }> = {}) => ({
  shiftDate: SHIFT_DATE,
  preTripCompleted: false,
  postTripCompleted: false,
  ...overrides,
});

/** A signed, queued PreTrip on `shiftDate` — the state the owner's phone was
 *  in the moment the server refused it. */
async function queuedDraft(shiftDate = SHIFT_DATE, withPhoto = false) {
  const started = await startDraft('PreTrip', template.id, 'mut-1', {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: 'Truck 12',
    shiftDate,
    timeZone: 'America/New_York',
  });
  const answered = await saveDraftAnswer(started, 'exterior', 'tires', {
    result: 'Pass',
    note: null,
    severity: null,
  });
  const evidenced = withPhoto
    ? await enqueuePtiPhoto(answered, 'exterior', 'tires', 'file:///tmp/photo.jpg')
    : answered;
  const signed = await stagePtiSignature(evidenced, 'file:///tmp/signature.png');
  return queuePtiSubmission(signed, null);
}

/** What the sign-out gate counts (`workspace-switch-gate.ts`). */
async function unsentCommandCount() {
  return (await listDraftCommands('PreTrip')).filter((command) =>
    isUnsentPtiCommand(command.status)
  ).length;
}

beforeEach(() => {
  nativeState.values = {};
  nativeState.online = true;
  nativeState.deleted = [];
  submitPti.mockReset();
  uploadPtiPhoto.mockReset();
});

describe('a refused submit is no longer a tombstone', () => {
  it('re-arms after a 409 and lands on the next pass when the server shows no row', async () => {
    await queuedDraft();
    submitPti.mockRejectedValueOnce(
      new ApiRequestError(409, 'This equipment is no longer assigned and active.', {
        error: 'This equipment is no longer assigned and active.',
        reason: 'equipment_not_assigned',
      })
    );

    await syncPtiDraft('PreTrip', lookup);
    let commands = await listDraftCommands('PreTrip');
    expect(commands[0].status).toBe('blocked');

    // Before the fix this was the end of PTI on this install: 25 further
    // passes never called the transport again (measured in the root-cause
    // report). The launch reconcile is what changes that.
    await syncPtiDraft('PreTrip', lookup);
    expect(submitPti).toHaveBeenCalledTimes(1);

    const outcome = await reconcilePtiAgainstToday(today());
    expect(outcome.rearmed).toBe(1);
    commands = await listDraftCommands('PreTrip');
    expect(commands[0].status).toBe('queued');
    expect(commands[0].error).toBeNull();

    submitPti.mockResolvedValueOnce({ inspection: { id: 'insp-1' } });
    await syncPtiDraft('PreTrip', lookup);
    expect(submitPti).toHaveBeenCalledTimes(2);
    // Acknowledged AND released: the checklist and Today see nothing, so the
    // driver can start the next inspection. The row itself is retained (still
    // retired) only until the success screen is dismissed or the next launch
    // reconciles — which the very next call proves.
    expect(await activeDraft('PreTrip')).toBeNull();
    expect((await loadDraftForSync('PreTrip'))?.retiredAt).not.toBeNull();
    // The row itself survives the pass so the success screen can render the
    // acknowledgement; the launch sweep is what finally collects it.
    expect(await reconcilePtiAgainstToday(today({ preTripCompleted: true }))).toEqual({
      retired: 0,
      rearmed: 0,
      discarded: 1,
      unfiled: 0,
    });
    expect(await loadDraftForSync('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
  });

  it('is idempotent — a second reconcile over the same store changes nothing', async () => {
    await queuedDraft();
    submitPti.mockRejectedValueOnce(new ApiRequestError(409, 'refused', { reason: 'x' }));
    await syncPtiDraft('PreTrip', lookup);

    await reconcilePtiAgainstToday(today());
    const afterFirst = nativeState.values[Object.keys(nativeState.values)[0]];
    const second = await reconcilePtiAgainstToday(today());

    expect(second).toEqual({ retired: 0, rearmed: 0, discarded: 0, unfiled: 0 });
    expect(nativeState.values[Object.keys(nativeState.values)[0]]).toBe(afterFirst);
  });
});

describe('the driver is released the moment the submit is acknowledged', () => {
  it('releases even while a photo is permanently blocked', async () => {
    await queuedDraft(SHIFT_DATE, true);
    submitPti.mockResolvedValueOnce({ inspection: { id: 'insp-1' } });
    uploadPtiPhoto.mockRejectedValueOnce(new ApiRequestError(413, 'Photo too large.'));

    await syncPtiDraft('PreTrip', lookup);

    // The checklist and Today see nothing — the driver can start the next one.
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await loadDraftByKey('PreTrip')).toBeNull();
    // The sync loop still does, because the blocked photo needs the
    // inspectionId and the file path that only the draft holds.
    const forSync = await loadDraftForSync('PreTrip');
    expect(forSync?.retiredAt).not.toBeNull();
    expect(forSync?.inspectionId).toBe('insp-1');
    expect(await pendingDraftKeys()).toEqual(['PreTrip']);
  });

  it('opens a FRESH checklist for the next shift over a retired draft', async () => {
    await queuedDraft(SHIFT_DATE, true);
    submitPti.mockResolvedValueOnce({ inspection: { id: 'insp-1' } });
    uploadPtiPhoto.mockRejectedValueOnce(new ApiRequestError(413, 'Photo too large.'));
    await syncPtiDraft('PreTrip', lookup);
    expect((await loadDraftForSync('PreTrip'))?.retiredAt).not.toBeNull();

    const fresh = await startDraft('PreTrip', template.id, 'mut-2', {
      truckId: 'truck-1',
      trailerId: null,
      tripId: null,
      equipmentLabel: 'Truck 12',
      shiftDate: '2026-09-09',
      timeZone: 'America/New_York',
    });

    // A NEW exactly-once identity, no `completedAt` — so the checklist
    // screen's redirect to the success screen cannot fire.
    expect(fresh.clientMutationId).toBe('mut-2');
    expect(fresh.completedAt).toBeNull();
    expect(fresh.retiredAt).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
  });
});

describe('a draft that can never be accepted is retired and cancelled', () => {
  it('KEEPS the signed evidence of a draft whose shift day left the window', async () => {
    // The review's HIGH finding, inverted into a test: this used to delete the
    // draft, its signature and its photos two days after a permanent refusal,
    // with no driver notice and no trace. A signed DVIR the server never
    // received exists on this phone and nowhere else.
    await queuedDraft('2026-09-01', true);
    submitPti.mockRejectedValueOnce(
      new ApiRequestError(400, 'shiftDate must be the current or previous day in your time zone.', {
        reason: 'invalid_shift_date',
      })
    );
    await syncPtiDraft('PreTrip', lookup);
    // The refused submit plus the photo that will never accompany it.
    expect(await unsentCommandCount()).toBe(2);

    const outcome = await reconcilePtiAgainstToday(today());

    expect(outcome.retired).toBe(1);
    expect(outcome.unfiled).toBe(1);
    // Nothing left to send, so sign-out stops refusing — the confirmation the
    // owner would feel first.
    expect(await unsentCommandCount()).toBe(0);
    // Released: it blocks nothing.
    expect(await activeDraft('PreTrip')).toBeNull();
    // But NOT collected, and stamped so a screen can say why.
    expect(outcome.discarded).toBe(0);
    const kept = await loadDraftForSync('PreTrip');
    expect(kept?.unfiledAt).not.toBeNull();
    expect(kept?.signatureUri ?? kept?.photos.length).toBeTruthy();
    expect(nativeState.deleted).not.toContain('file:///documents/pti-evidence/PreTrip');
    // And a second launch does not quietly change its mind.
    expect((await reconcilePtiAgainstToday(today())).discarded).toBe(0);
    expect(await collectRetiredPtiDrafts()).toBe(0);
  });

  it('makes the unfiled draft OBSERVABLE to the screens that must surface it', async () => {
    await queuedDraft('2026-09-01');
    submitPti.mockRejectedValueOnce(
      new ApiRequestError(400, 'bad shift date', { reason: 'invalid_shift_date' })
    );
    await syncPtiDraft('PreTrip', lookup);
    await reconcilePtiAgainstToday(today());

    // `useLocalPtiDraftTypes` (the Today card) and the success screen read the
    // store through these two: a retirement-aware reader alone would show
    // nothing at all, which is how the evidence stayed invisible.
    const all = await listAllPtiDrafts();
    expect(all.filter((entry) => entry.unfiledAt !== null).map((entry) => entry.type)).toEqual([
      'PreTrip',
    ]);
    expect(all.filter((entry) => entry.retiredAt === null)).toEqual([]);
    expect((await loadDraftForSync('PreTrip'))?.completedAt).not.toBeNull();

    // The driver's own explicit discard is the only thing that removes it.
    expect(await discardRefusedDraft('PreTrip', { serverHasRowForShift: false })).toBe('discarded');
    expect(await loadDraftForSync('PreTrip')).toBeNull();
  });

  it('retires rather than re-arms when the server already holds the row', async () => {
    await queuedDraft();
    submitPti.mockRejectedValueOnce(new ApiRequestError(409, 'refused', { reason: 'x' }));
    await syncPtiDraft('PreTrip', lookup);

    const outcome = await reconcilePtiAgainstToday(today({ preTripCompleted: true }));

    expect(outcome.rearmed).toBe(0);
    expect(outcome.retired).toBe(1);
    expect(outcome.unfiled).toBe(0);
    expect(await unsentCommandCount()).toBe(0);
  });
});

describe('the launch sweep collects what the sync loop deliberately left', () => {
  it('deletes an acknowledged draft the driver never dismissed', async () => {
    await queuedDraft();
    submitPti.mockResolvedValueOnce({ inspection: { id: 'insp-1' } });
    await syncPtiDraft('PreTrip', lookup);
    // The loop retires but does not collect — the success screen may be open
    // reading it. Nothing is pending, so no later pass would ever revisit it.
    expect((await loadDraftForSync('PreTrip'))?.retiredAt).not.toBeNull();
    expect(await pendingDraftKeys()).toEqual([]);

    const outcome = await reconcilePtiAgainstToday(today({ preTripCompleted: true }));

    expect(outcome.discarded).toBe(1);
    expect(await loadDraftForSync('PreTrip')).toBeNull();
  });

  it('does not collect a retired draft whose photos are still queued', async () => {
    await queuedDraft(SHIFT_DATE, true);
    submitPti.mockResolvedValueOnce({ inspection: { id: 'insp-1' } });
    uploadPtiPhoto.mockRejectedValueOnce(new ApiRequestError(413, 'Photo too large.'));
    await syncPtiDraft('PreTrip', lookup);

    expect(await collectRetiredPtiDrafts()).toBe(0);
    expect((await loadDraftForSync('PreTrip'))?.inspectionId).toBe('insp-1');
  });
});

describe('the once-per-answer gate is per DRIVER', () => {
  it('does not let one driver consume the other driver\'s reconcile', () => {
    const answer = today();
    expect(ptiTodayTruthKey(answer, 'driver-a')).not.toBe(
      ptiTodayTruthKey(answer, 'driver-b')
    );
    expect(ptiTodayTruthKey(answer, 'driver-a')).toBe(
      ptiTodayTruthKey(today(), 'driver-a')
    );
    // Signed out is its own bucket, never a wildcard that matches a driver.
    expect(ptiTodayTruthKey(answer, null)).not.toBe(ptiTodayTruthKey(answer, 'driver-a'));
  });
});

describe('the escape hatch', () => {
  it('deletes the draft, its commands and its evidence, and clears the sign-out gate', async () => {
    await queuedDraft(SHIFT_DATE, true);
    submitPti.mockRejectedValueOnce(new ApiRequestError(409, 'refused', { reason: 'x' }));
    await syncPtiDraft('PreTrip', lookup);
    expect(await unsentCommandCount()).toBeGreaterThan(0);

    const outcome = await discardRefusedDraft('PreTrip', { serverHasRowForShift: false });

    expect(outcome).toBe('discarded');
    expect(await loadDraftForSync('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toEqual([]);
    expect(await unsentCommandCount()).toBe(0);
    expect(nativeState.deleted.some((uri) => uri.startsWith('file:///documents/pti-evidence-v2/PreTrip/'))).toBe(true);
  });

  it('REFUSES to delete when the server already holds this shift, and retires instead', async () => {
    await queuedDraft();
    submitPti.mockRejectedValueOnce(new ApiRequestError(409, 'refused', { reason: 'x' }));
    await syncPtiDraft('PreTrip', lookup);

    const outcome = await discardRefusedDraft('PreTrip', { serverHasRowForShift: true });

    expect(outcome).toBe('retired');
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await unsentCommandCount()).toBe(0);
  });
});

describe('PTI joins the 401 sweep', () => {
  it('resumes a submit blocked on authentication once a new session signs in', async () => {
    await queuedDraft();
    submitPti.mockRejectedValueOnce(new ApiRequestError(401, 'Unauthorized'));
    await syncPtiDraft('PreTrip', lookup, { authenticationKey: 'session-a' });

    let commands = await listDraftCommands('PreTrip');
    expect(commands[0].status).toBe('blocked');
    expect(commands[0].errorCode).toBe('authentication_required');
    expect(commands[0].blockedAuthenticationKey).toBe('session-a');

    // Same key: a re-queue here would be a spin, not a recovery.
    expect(await resumePtiAuthenticationCommands('session-a')).toBe(0);
    expect(await resumePtiAuthenticationCommands('session-b')).toBe(1);
    commands = await listDraftCommands('PreTrip');
    expect(commands[0].status).toBe('queued');
    expect(commands[0].blockedAuthenticationKey).toBeNull();
  });
});
