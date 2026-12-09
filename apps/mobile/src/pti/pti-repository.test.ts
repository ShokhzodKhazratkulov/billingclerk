import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  claimPtiCommand,
  completePtiCommand,
  deferPtiCommand,
  discardDraftIfFullySynced,
  enqueuePtiPhoto,
  listDraftCommands,
  listAllPtiDrafts,
  loadLastAcknowledgedPti,
  nextPtiRetryAt,
  pendingDraftKeys,
  queuePtiSubmission,
  removePtiPhoto,
  retirePtiDraft,
  saveDraftAnswer,
  saveDraftFields,
  stagePtiSignature,
  startDraft,
} = await import('./pti-repository');

describe('distinct scheduled operations', () => {
  it('retains a signed offline report and its original request ID when starting another operation', async () => {
    const rig = { truckId: 'truck', trailerId: null, tripId: null, equipmentLabel: 'Truck 3', shiftDate: '2026-09-11', timeZone: 'UTC' };
    const first = await startDraft('PreTrip', 'template-1', 'routine-report', { ...rig, reportContext: { purpose: 'routine' } });
    const signed = await stagePtiSignature(first, 'file:///tmp/first-signature.png');
    await queuePtiSubmission(signed, null);
    const next = await startDraft('PreTrip', 'template-1', 'event-report', { ...rig, reportContext: { purpose: 'beforeLoading', operation: { kind: 'load', id: 'load-2' } } });
    const reports = await listAllPtiDrafts();
    const retained = reports.find((report) => report.clientMutationId === 'routine-report');
    expect(reports).toHaveLength(2);
    expect(retained?.key).toBe('PreTrip:routine-report');
    expect(retained?.signatureUri).toBe(signed.signatureUri);
    expect((await listDraftCommands('PreTrip:routine-report')).some((command) => command.kind === 'submit-inspection')).toBe(true);
    expect(next.clientMutationId).toBe('event-report');
    expect(nativeState.deleted).toEqual([]);
  });
});

beforeEach(() => {
  nativeState.values = {};
  nativeState.copies = [];
  nativeState.deleted = [];
});

describe('startDraft', () => {
  it('mints a fresh draft when none exists', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    expect(draft.type).toBe('PreTrip');
    expect(draft.templateId).toBe('template-1');
    expect(draft.clientMutationId).toBe('mut-1');
    expect(draft.completedAt).toBeNull();
    expect(draft.answers).toEqual({});
  });

  it('resumes the same in-progress draft rather than overwriting it', async () => {
    const first = await startDraft('PreTrip', 'template-1', 'mut-1');
    await saveDraftAnswer(first, 'exterior', 'tires', {
      result: 'Pass',
      note: null,
      severity: null,
    });
    const resumed = await startDraft('PreTrip', 'template-1', 'mut-2');
    expect(resumed.clientMutationId).toBe('mut-1');
    expect(Object.keys(resumed.answers)).toContain('exterior::tires');
  });

  it('THE EXACTLY-ONCE IDENTITY: keeps the SAME clientMutationId across relaunches', async () => {
    const first = await startDraft('PreTrip', 'template-1', 'mut-1');
    await queuePtiSubmission(await stagePtiSignature(first, 'file:///tmp/submit-signature.png'), null);
    // Relaunch: the draft has not finished syncing, so the same id resumes.
    const resumed = await startDraft('PreTrip', 'template-1', 'mut-should-be-ignored');
    expect(resumed.clientMutationId).toBe('mut-1');
  });
});

describe('saveDraftAnswer / saveDraftFields', () => {
  it('stores and clears an answer by composite key', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const withAnswer = await saveDraftAnswer(draft, 'exterior', 'tires', {
      result: 'Fail',
      note: 'flat',
      severity: 'Minor',
    });
    expect(withAnswer.answers['exterior::tires']).toEqual({
      result: 'Fail',
      note: 'flat',
      severity: 'Minor',
    });
    const cleared = await saveDraftAnswer(withAnswer, 'exterior', 'tires', null);
    expect(cleared.answers['exterior::tires']).toBeUndefined();
  });

  it('patches equipmentLabel and odometer', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const next = await saveDraftFields(draft, { equipmentLabel: 'Unit 17', odometer: 500 });
    expect(next.equipmentLabel).toBe('Unit 17');
    expect(next.odometer).toBe(500);
  });
});

describe('photo and signature staging', () => {
  it('copies the source photo into durable storage and queues an upload command', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const next = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/photo.jpg');
    expect(next.photos).toHaveLength(1);
    expect(next.photos[0].status).toBe('queued');
    expect(nativeState.copies).toHaveLength(1);
    expect(nativeState.copies[0].source).toBe('file:///tmp/photo.jpg');

    const commands = await listDraftCommands(next.key);
    expect(commands).toHaveLength(1);
    expect(commands[0].kind).toBe('upload-photo');
    expect(commands[0].entityId).toBe(next.photos[0].id);
  });

  it('removes a queued photo and deletes its file', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    const id = withPhoto.photos[0].id;
    const after = await removePtiPhoto(withPhoto, id);
    expect(after.photos).toHaveLength(0);
    expect(nativeState.deleted).toContain(withPhoto.photos[0].localUri);
  });

  it('stages a signature into durable storage', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const next = await stagePtiSignature(draft, 'file:///tmp/sig.png');
    expect(next.signatureUri).toContain('pti-evidence-v2/PreTrip/mut-1/');
    expect(nativeState.copies).toHaveLength(1);
  });
});

describe('queuePtiSubmission', () => {
  it('sets completedAt once and ensures exactly one submit command', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const first = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), { lat: 1, lng: 2 });
    expect(first.completedAt).not.toBeNull();
    expect(first.lat).toBe(1);
    expect(first.lng).toBe(2);
    const second = await queuePtiSubmission(first, { lat: 9, lng: 9 });
    // completedAt does not move on a second call (idempotent re-entry).
    expect(second.completedAt).toBe(first.completedAt);
    const commands = await listDraftCommands(first.key);
    expect(commands.filter((c) => c.kind === 'submit-inspection')).toHaveLength(1);
  });
});

describe('command lifecycle: claim / complete / defer', () => {
  it('claim marks a command syncing and increments attempts', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [command] = await listDraftCommands(queued.key);
    const claimed = await claimPtiCommand(command.id);
    expect(claimed?.status).toBe('syncing');
    expect(claimed?.attempts).toBe(1);
  });

  it('claim refuses a command that is already syncing', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [command] = await listDraftCommands(queued.key);
    await claimPtiCommand(command.id);
    const secondClaim = await claimPtiCommand(command.id);
    expect(secondClaim).toBeNull();
  });

  it('complete stores the inspectionId on the draft for submit-inspection', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [command] = await listDraftCommands(queued.key);
    await claimPtiCommand(command.id);
    const completed = await completePtiCommand(command.id, { inspectionId: 'insp-1' });
    expect(completed?.inspectionId).toBe('insp-1');
    const commands = await listDraftCommands(queued.key);
    expect(commands[0].status).toBe('done');
  });

  it('complete marks a photo done and stores its remote id', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    const commands = await listDraftCommands(withPhoto.key);
    const photoCommand = commands.find((c) => c.kind === 'upload-photo')!;
    await claimPtiCommand(photoCommand.id);
    const completed = await completePtiCommand(photoCommand.id, { resultId: 'photo-remote-1' });
    expect(completed?.photos[0].status).toBe('done');
    expect(completed?.photos[0].remoteId).toBe('photo-remote-1');
  });

  it('defer keeps a retryable command queued for a future attempt', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [command] = await listDraftCommands(queued.key);
    await claimPtiCommand(command.id);
    await deferPtiCommand(command.id, {
      status: 'retryable',
      errorCode: 'http_500',
      error: 'server error',
      nextAttemptAt: '2026-08-06T00:00:00.000Z',
    });
    const [after] = await listDraftCommands(queued.key);
    expect(after.status).toBe('retryable');
    expect(after.nextAttemptAt).toBe('2026-08-06T00:00:00.000Z');
  });

  it('defer marks a photo blocked when the server permanently rejects it', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    const [photoCommand] = await listDraftCommands(withPhoto.key);
    await claimPtiCommand(photoCommand.id);
    const after = await deferPtiCommand(photoCommand.id, {
      status: 'blocked',
      errorCode: 'http_422',
      error: 'rejected',
    });
    expect(after?.photos[0].status).toBe('blocked');
  });
});

describe('discardDraftIfFullySynced', () => {
  it('does nothing while the submission is still pending', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    expect(await discardDraftIfFullySynced('PreTrip')).toBe(false);
    expect(await activeDraft('PreTrip')).not.toBeNull();
    void queued;
  });

  it('does nothing while a photo is still pending, even if the submission is done', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    const queued = await queuePtiSubmission(await stagePtiSignature(withPhoto, 'file:///tmp/submit-signature.png'), null);
    const commands = await listDraftCommands(queued.key);
    const submit = commands.find((c) => c.kind === 'submit-inspection')!;
    await claimPtiCommand(submit.id);
    await completePtiCommand(submit.id, { inspectionId: 'insp-1' });
    expect(await discardDraftIfFullySynced('PreTrip')).toBe(false);
  });

  it('clears the draft and its evidence directory once everything is done', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const withPhoto = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    const queued = await queuePtiSubmission(await stagePtiSignature(withPhoto, 'file:///tmp/submit-signature.png'), null);
    const commands = await listDraftCommands(queued.key);
    const submit = commands.find((c) => c.kind === 'submit-inspection')!;
    const photo = commands.find((c) => c.kind === 'upload-photo')!;
    await claimPtiCommand(submit.id);
    await completePtiCommand(submit.id, { inspectionId: 'insp-1' });
    await claimPtiCommand(photo.id);
    await completePtiCommand(photo.id, { resultId: 'photo-1' });

    expect(await discardDraftIfFullySynced('PreTrip')).toBe(true);
    expect(await activeDraft('PreTrip')).toBeNull();
    expect(await listDraftCommands('PreTrip')).toHaveLength(0);
  });

  it('lets a NEW draft start fresh once the old one is fully synced', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [submit] = await listDraftCommands(queued.key);
    await claimPtiCommand(submit.id);
    await completePtiCommand(submit.id, { inspectionId: 'insp-1' });
    await discardDraftIfFullySynced('PreTrip');

    const fresh = await startDraft('PreTrip', 'template-2', 'mut-new');
    expect(fresh.clientMutationId).toBe('mut-new');
    expect(fresh.completedAt).toBeNull();
  });
});

describe('lastAcknowledged — survives the draft it was about (D-2026-0909-10)', () => {
  it('is null before anything is ever acknowledged', async () => {
    expect(await loadLastAcknowledgedPti('PreTrip')).toBeNull();
  });

  it('is stamped only when retirePtiDraft runs for a genuine acknowledgement', async () => {
    await startDraft('PreTrip', 'template-1', 'mut-1');
    await retirePtiDraft('PreTrip', {
      cancelCommands: false,
      reason: 'submit-acknowledged',
    });
    expect(await loadLastAcknowledgedPti('PreTrip')).not.toBeNull();
  });

  it('is NOT stamped for the other two retirement reasons', async () => {
    await startDraft('PreTrip', 'template-1', 'mut-1');
    await retirePtiDraft('PreTrip', {
      cancelCommands: true,
      reason: 'server-already-has-row',
    });
    expect(await loadLastAcknowledgedPti('PreTrip')).toBeNull();

    await startDraft('PostTrip', 'template-1', 'mut-2');
    await retirePtiDraft('PostTrip', {
      cancelCommands: true,
      reason: 'shift-window-closed',
      unfiled: true,
    });
    expect(await loadLastAcknowledgedPti('PostTrip')).toBeNull();
  });

  it('outlives discardDraftIfFullySynced deleting the draft it was about', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [submit] = await listDraftCommands(queued.key);
    await claimPtiCommand(submit.id);
    await completePtiCommand(submit.id, { inspectionId: 'insp-1' });
    await retirePtiDraft('PreTrip', {
      cancelCommands: false,
      reason: 'submit-acknowledged',
    });

    expect(await discardDraftIfFullySynced('PreTrip')).toBe(true);
    expect(await activeDraft('PreTrip')).toBeNull();
    // The whole point: the draft is gone, but the fact it was acknowledged
    // is not — this is what `pti-success-copy.ts` reads once `draft` is null.
    expect(await loadLastAcknowledgedPti('PreTrip')).not.toBeNull();
  });
});

describe('pendingDraftKeys / nextPtiRetryAt', () => {
  it('lists only keys with undone commands', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    expect(await pendingDraftKeys()).toEqual(['PreTrip']);
  });

  it('reports the earliest retryable nextAttemptAt', async () => {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    const queued = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const [command] = await listDraftCommands(queued.key);
    await claimPtiCommand(command.id);
    await deferPtiCommand(command.id, {
      status: 'retryable',
      errorCode: 'http_500',
      error: 'server error',
      nextAttemptAt: '2026-08-06T00:00:00.000Z',
    });
    expect(await nextPtiRetryAt()).toBe('2026-08-06T00:00:00.000Z');
  });

  it('returns null when nothing is waiting on a retry timer', async () => {
    expect(await nextPtiRetryAt()).toBeNull();
  });
});
