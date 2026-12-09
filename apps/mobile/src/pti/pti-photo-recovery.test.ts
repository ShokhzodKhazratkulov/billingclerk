import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';
import { PTI_PHOTO_CAP } from '@billingclerk/shared/pti-evidence-limits';
import type { PtiCommandStatus, PtiDraft } from './pti-store';

const authorize = vi.hoisted(() => vi.fn());
vi.mock('./pti-reopen-transport', () => ({ authorizePtiReopen: authorize }));

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  files: new Set<string>(),
  deleted: [] as string[],
  events: [] as string[],
  failNextWrite: false,
  copyHook: null as ((destination: string) => Promise<void>) | null,
}));

vi.mock('expo-sqlite/kv-store', () => ({ default: {
  getItem: vi.fn(async (key: string) => nativeState.values[key] ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    if (nativeState.failNextWrite) {
      nativeState.failNextWrite = false;
      throw new Error('SQLite write failed.');
    }
    nativeState.values[key] = value;
    nativeState.events.push('store-committed');
  }),
  removeItem: vi.fn(async (key: string) => { delete nativeState.values[key]; }),
} }));

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => typeof part === 'string' ? part : part.uri)
        .map((part) => part.replace(/\/$/, '')).join('/');
    }
    create() {}
    delete() { nativeState.deleted.push(this.uri); }
  }
  class File extends Directory {
    async copy(destination: File) {
      nativeState.files.add(destination.uri);
      await nativeState.copyHook?.(destination.uri);
    }
    delete() {
      nativeState.deleted.push(this.uri);
      nativeState.files.delete(this.uri);
      nativeState.events.push('file-deleted');
    }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///documents/' } } };
});

const {
  activeDraft, deferPtiCommand, enqueuePtiPhoto, listDraftCommands,
  queuePtiSubmission, removePtiPhoto, saveDraftAnswer, stagePtiSignature, startDraft,
} = await import('./pti-repository');
const { replacePtiPhoto } = await import('./pti-evidence');
const { mutateStore, ptiCommandIdentity, readStore } = await import('./pti-store');
const { reopenPtiForMissingPhotos } = await import('./pti-photo-recovery');

beforeEach(() => {
  bindActorScope({ userId: 'photo-recovery-driver', orgId: 'photo-recovery-org' });
  nativeState.values = {};
  nativeState.files.clear();
  nativeState.deleted = [];
  nativeState.events = [];
  nativeState.failNextWrite = false;
  nativeState.copyHook = null;
  authorize.mockReset();
  authorize.mockResolvedValue({ ok: true, inspection: null, replacementClientMutationId: 'replacement-mutation-1', photos: [] });
});

describe('durable photo editing before re-signing', () => {
  it('removes only the selected photo and its queued command, committing before unlink', async () => {
    let draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    draft = await enqueuePtiPhoto(draft, 'walk_around', 'tires', 'file:///camera/tire.jpg');
    draft = await enqueuePtiPhoto(draft, 'cab_running', 'air_brakes', 'file:///camera/brakes.jpg');
    const removed = draft.photos[0];
    const retained = draft.photos[1];
    nativeState.events = [];
    const after = await removePtiPhoto(draft, removed.id);
    expect(after.photos).toEqual([retained]);
    expect((await listDraftCommands(draft.key)).map((entry) => entry.entityId)).toEqual([retained.id]);
    expect(nativeState.events).toEqual(['store-committed', 'file-deleted']);
    expect(nativeState.files.has(removed.localUri)).toBe(false);
    expect(nativeState.files.has(retained.localUri)).toBe(true);
  });

  it('keeps the photo, queued command and only file copy when the metadata write fails', async () => {
    let draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    draft = await enqueuePtiPhoto(draft, 'walk_around', 'tires', 'file:///camera/tire.jpg');
    const before = await readStore();
    nativeState.failNextWrite = true;
    await expect(removePtiPhoto(draft, draft.photos[0].id)).rejects.toThrow('SQLite write failed.');
    expect(await readStore()).toEqual(before);
    expect(nativeState.files.has(draft.photos[0].localUri)).toBe(true);
    expect(nativeState.deleted).toEqual([]);
  });

  it('a stale unsigned snapshot cannot add or remove evidence after the durable draft was submitted', async () => {
    let draft = await startDraft('PreTrip', 'template-1', 'mut-1');
    draft = await enqueuePtiPhoto(draft, 'walk_around', 'tires', 'file:///camera/tire.jpg');
    const signed = await stagePtiSignature(draft, 'file:///camera/signature.png');
    await queuePtiSubmission(signed, null);
    const before = await readStore();
    const retainedFiles = [...nativeState.files];
    await expect(removePtiPhoto(draft, draft.photos[0].id)).rejects.toThrow(/already signed/);
    await expect(enqueuePtiPhoto(draft, 'cab_running', 'air_brakes', 'file:///camera/brakes.jpg')).rejects.toThrow(/already signed/);
    expect(await readStore()).toEqual(before);
    expect([...nativeState.files]).toEqual(retainedFiles);
    // The rejected new durable copy is cleaned, while every existing file stays.
    expect(nativeState.deleted).toHaveLength(1);
    expect(retainedFiles).not.toContain(nativeState.deleted[0]);
  });

  it('enforces the global cap against the durable state even when the caller holds an empty snapshot', async () => {
    const stale = await startDraft('PreTrip', 'template-1', 'mut-1');
    let current = stale;
    for (let index = 0; index < PTI_PHOTO_CAP; index++) {
      current = await enqueuePtiPhoto(current, 'walk_around', 'tires', `file:///camera/${index}.jpg`);
    }
    const before = await readStore();
    await expect(enqueuePtiPhoto(stale, 'cab_running', 'air_brakes', 'file:///camera/overflow.jpg'))
      .rejects.toThrow(`already has ${PTI_PHOTO_CAP} photos`);
    expect(await readStore()).toEqual(before);
    expect(nativeState.files.size).toBe(PTI_PHOTO_CAP);
    expect(await listDraftCommands(stale.key)).toHaveLength(PTI_PHOTO_CAP);
    expect(nativeState.deleted).toHaveLength(1);
  });
});

async function refusedDraft() {
  let draft = await startDraft('PreTrip', 'template-1', 'stable-mutation-1', {
    truckId: 'truck-1', trailerId: null, tripId: null, equipmentLabel: 'Truck 101',
    shiftDate: '2026-09-10', timeZone: 'America/New_York',
  });
  draft = await saveDraftAnswer(draft, 'walk_around', 'tires', {
    result: 'Fail', note: 'Cut sidewall.', severity: 'NeedsRepair',
  });
  draft = await saveDraftAnswer(draft, 'cab_running', 'air_brakes', {
    result: 'Fail', note: 'Low pressure.', severity: 'OutOfService',
  });
  draft = await enqueuePtiPhoto(draft, 'walk_around', 'tires', 'file:///camera/tire.jpg');
  draft = await stagePtiSignature(draft, 'file:///camera/signature.png');
  draft = await queuePtiSubmission(draft, { lat: 40, lng: -74 });
  const command = (await listDraftCommands(draft.key)).find((entry) => entry.kind === 'submit-inspection')!;
  await deferPtiCommand(command.id, { status: 'blocked', errorCode: 'photo_required', error: 'Add a photo for each defect.' });
  return { draft: (await activeDraft('PreTrip'))!, submit: command };
}

describe('explicit recovery from a missing-photo refusal', () => {
  it.each(['invalid_photos', 'request_too_large', 'photo_preparation_required'])(
    'reopens %s while retaining originals and rotating fenced queue identities', async (errorCode) => {
      const { draft, submit } = await refusedDraft();
      await deferPtiCommand(submit.id, { status: 'blocked', errorCode, error: 'Photo preparation failed.' });
      const existingFiles = [...nativeState.files];
      const photoCommands = (await listDraftCommands(draft.key)).filter((entry) => entry.kind === 'upload-photo');
      expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('reopened');
      const reopened = (await activeDraft('PreTrip'))!;
      expect(reopened.answers).toEqual(draft.answers);
      expect(reopened.clientMutationId).toBe('replacement-mutation-1');
      expect(reopened.photos).toEqual(draft.photos.map((photo) => ({
        ...photo, status: 'failed', error: 'This photo needs to be prepared again.',
      })));
      expect(reopened.signatureUri).toBeNull();
      expect(reopened.completedAt).toBeNull();
      const rebuilt = await listDraftCommands(draft.key);
      expect(rebuilt.map((command) => command.entityId)).toEqual(photoCommands.map((command) => command.entityId));
      expect(rebuilt.every((command) => command.requestId.startsWith('replacement-mutation-1-photo-'))).toBe(true);
      expect(rebuilt.every((command) => !photoCommands.some((old) => old.id === command.id))).toBe(true);
      expect([...nativeState.files]).toEqual(existingFiles);
      expect(nativeState.deleted).toEqual([]);
    }
  );

  it('keeps answers and original evidence, rotates the fenced identity and requires a new signature', async () => {
    const { draft, submit } = await refusedDraft();
    const oldSignature = draft.signatureUri!;
    const beforeCommands = await listDraftCommands(draft.key);
    expect(nativeState.files.has(oldSignature)).toBe(true);
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('reopened');
    const reopened = (await activeDraft('PreTrip'))!;
    expect(reopened.answers).toEqual(draft.answers);
    expect(reopened.photos).toEqual(draft.photos);
    expect(reopened.clientMutationId).toBe('replacement-mutation-1');
    expect(reopened.startedAt).toBe(draft.startedAt);
    expect(reopened.shiftDate).toBe(draft.shiftDate);
    expect(reopened.signatureUri).toBeNull();
    expect(reopened.completedAt).toBeNull();
    expect(nativeState.files.has(oldSignature)).toBe(true);
    expect(nativeState.deleted).toEqual([]);
    const rebuilt = await listDraftCommands(draft.key);
    expect(rebuilt.map((command) => command.entityId)).toEqual(beforeCommands.filter((entry) => entry.id !== submit.id).map((command) => command.entityId));
    expect(rebuilt.every((command) => command.requestId.startsWith('replacement-mutation-1-photo-'))).toBe(true);
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
  });

  it('cannot submit before re-signing; afterward it uses the server-issued replacement identity', async () => {
    const { draft, submit } = await refusedDraft();
    await reopenPtiForMissingPhotos('PreTrip');
    let reopened = (await activeDraft('PreTrip'))!;
    await expect(queuePtiSubmission(reopened, null)).rejects.toThrow(/sign.*inspection/i);
    // A caller still holding the old signed snapshot cannot bypass the
    // durable signature pointer that recovery just cleared.
    await expect(queuePtiSubmission(draft, null)).rejects.toThrow(/sign.*inspection/i);
    expect((await listDraftCommands(reopened.key)).some((entry) => entry.kind === 'submit-inspection')).toBe(false);
    reopened = await enqueuePtiPhoto(reopened, 'cab_running', 'air_brakes', 'file:///camera/air-brakes.jpg');
    expect((await listDraftCommands(reopened.key)).some((entry) => entry.kind === 'submit-inspection')).toBe(false);
    const resigned = await stagePtiSignature(reopened, 'file:///camera/new-signature.png');
    expect(resigned.signatureUri).not.toBe(draft.signatureUri);
    expect(nativeState.deleted).not.toContain(draft.signatureUri);
    const queued = await queuePtiSubmission(resigned, null);
    const fresh = (await listDraftCommands(queued.key)).find((entry) => entry.kind === 'submit-inspection')!;
    expect(fresh.id).not.toBe(submit.id);
    expect(fresh.requestId).toBe('replacement-mutation-1');
    expect(fresh.status).toBe('queued');
    expect(fresh.attempts).toBe(0);
    expect(fresh.errorCode).toBeNull();
    expect(queued.completedAt).not.toBeNull();
    expect(queued.photos).toHaveLength(2);
  });

  it.each<PtiCommandStatus>(['queued', 'retryable', 'syncing', 'done', 'cancelled'])(
    'does not reopen a %s submit even if a stale photo_required code remains', async (status) => {
      const { submit } = await refusedDraft();
      await mutateStore((store) => { store.commands[ptiCommandIdentity(submit)].status = status; });
      const before = await readStore();
      expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
      expect(await readStore()).toEqual(before);
    }
  );

  it.each(['timeout', 'network_unreachable', 'http_500', 'invalid_prior_review', 'authentication_required'])(
    'does not rewrite signed work refused for %s', async (errorCode) => {
      const { submit } = await refusedDraft();
      await deferPtiCommand(submit.id, { status: 'blocked', errorCode, error: 'Other refusal.' });
      const before = await readStore();
      expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
      expect(await readStore()).toEqual(before);
    }
  );

  it.each<Partial<PtiDraft>>([
    { retiredAt: '2026-09-10T10:00:00.000Z' },
    { inspectionId: 'server-accepted-1' },
    { completedAt: null },
  ])('leaves an ineligible draft unchanged: %j', async (patch) => {
    await refusedDraft();
    await mutateStore((store) => { Object.assign(store.drafts.PreTrip, patch); });
    const before = await readStore();
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
    expect(await readStore()).toEqual(before);
  });

  it.each<PtiCommandStatus>(['syncing', 'done'])(
    'does not reopen while any photo command is %s', async (status) => {
      await refusedDraft();
      await mutateStore((store) => {
        const photo = Object.values(store.commands).find((entry) => entry.kind === 'upload-photo')!;
        photo.status = status;
      });
      const before = await readStore();
      expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
      expect(await readStore()).toEqual(before);
    }
  );

  it('neither an absent draft nor a refusal on another inspection type qualifies', async () => {
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
    await refusedDraft();
    expect(await reopenPtiForMissingPhotos('PostTrip')).toBe(false);
    expect((await activeDraft('PreTrip'))?.signatureUri).not.toBeNull();
  });
});

describe('server-authorized recovery across lost responses', () => {
  it('reconciles an accepted first attempt before a later local photo fault can unlock it', async () => {
    const { draft, submit } = await refusedDraft();
    await deferPtiCommand(submit.id, { status: 'blocked', errorCode: 'photo_preparation_required', error: 'Unreadable photo on retry.' });
    await mutateStore((store) => { store.commands[ptiCommandIdentity(submit)].attempts = 2; });
    const photoCommand = (await listDraftCommands(draft.key)).find((command) => command.kind === 'upload-photo')!;
    authorize.mockResolvedValue({ ok: true, inspection: { id: 'accepted-inspection' }, replacementClientMutationId: null,
      photos: [{ id: 'accepted-photo', clientMutationId: photoCommand.requestId }, { id: 'unrelated', clientMutationId: 'unrelated' }] });
    const originals = [...nativeState.files];
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('acknowledged');
    const store = await readStore();
    expect(store.drafts.PreTrip).toMatchObject({ clientMutationId: draft.clientMutationId,
      answers: draft.answers, signatureUri: draft.signatureUri, completedAt: draft.completedAt, inspectionId: 'accepted-inspection' });
    expect(store.drafts.PreTrip.retiredAt).not.toBeNull();
    expect(store.lastAcknowledged.PreTrip?.acknowledgedAt).toBeTruthy();
    expect(store.drafts.PreTrip.photos[0]).toMatchObject({ status: 'done', remoteId: 'accepted-photo' });
    expect((await listDraftCommands(draft.key)).every((command) => command.status === 'done')).toBe(true);
    expect([...nativeState.files]).toEqual(originals);
    expect(nativeState.deleted).toEqual([]);
    expect(authorize).toHaveBeenCalledWith(draft.clientMutationId);
  });

  it('leaves unmatched legacy photos queued after reconciling the accepted report', async () => {
    const { draft } = await refusedDraft();
    authorize.mockResolvedValue({ ok: true, inspection: { id: 'accepted' }, replacementClientMutationId: null, photos: [] });
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('acknowledged');
    const commands = await listDraftCommands(draft.key);
    expect(commands.find((command) => command.kind === 'upload-photo')?.status).toBe('queued');
    expect(commands.find((command) => command.kind === 'submit-inspection')?.status).toBe('done');
  });

  it('a lost fence response keeps signed work immutable; retry uses the stable server replacement', async () => {
    await refusedDraft();
    const before = await readStore();
    authorize.mockRejectedValueOnce(new Error('Connection lost after fencing.'));
    await expect(reopenPtiForMissingPhotos('PreTrip')).rejects.toThrow('Connection lost');
    expect(await readStore()).toEqual(before);
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('reopened');
    expect((await activeDraft('PreTrip'))?.clientMutationId).toBe('replacement-mutation-1');
    expect(nativeState.deleted).toEqual([]);
  });

  it('a failed local commit can retry the same durable fence without losing evidence', async () => {
    await refusedDraft();
    const before = await readStore();
    authorize.mockImplementationOnce(async () => {
      nativeState.failNextWrite = true;
      return { ok: true, inspection: null, replacementClientMutationId: 'replacement-mutation-1', photos: [] };
    });
    await expect(reopenPtiForMissingPhotos('PreTrip')).rejects.toThrow('SQLite write failed');
    expect(await readStore()).toEqual(before);
    expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('reopened');
    expect(nativeState.deleted).toEqual([]);
  });

  it.each(['changed-draft', 'changed-command', 'changed-actor'])(
    'a %s during authorization cannot receive the old response', async (change) => {
      const { submit } = await refusedDraft();
      const oldValues = { ...nativeState.values };
      authorize.mockImplementationOnce(async () => {
        if (change === 'changed-actor') bindActorScope({ userId: 'another-driver', orgId: 'another-org' });
        else await mutateStore((store) => {
          if (change === 'changed-draft') store.drafts.PreTrip.clientMutationId = 'new-local-draft';
          else store.commands[ptiCommandIdentity(submit)].attempts += 1;
        });
        return { ok: true, inspection: { id: 'old-response' }, replacementClientMutationId: null, photos: [] };
      });
      expect(await reopenPtiForMissingPhotos('PreTrip')).toBe(false);
      if (change === 'changed-actor') expect(nativeState.values).toEqual(oldValues);
      else expect((await readStore()).drafts.PreTrip.inspectionId).toBeNull();
      expect(nativeState.deleted).toEqual([]);
    }
  );

  it.each(['submission_superseded', 'http_413'])(
    'can resume a known %s refusal through the durable fence', async (errorCode) => {
      const { submit } = await refusedDraft();
      await deferPtiCommand(submit.id, { status: 'blocked', errorCode, error: 'Prior attempt refused.' });
      expect(await reopenPtiForMissingPhotos('PreTrip')).toBe('reopened');
      expect((await activeDraft('PreTrip'))?.clientMutationId).toBe('replacement-mutation-1');
    }
  );

  it('never accepts a fence that returns the same id for an edited attestation', async () => {
    const { draft } = await refusedDraft();
    const before = await readStore();
    authorize.mockResolvedValue({ ok: true, inspection: null, replacementClientMutationId: draft.clientMutationId, photos: [] });
    await expect(reopenPtiForMissingPhotos('PreTrip')).rejects.toThrow('did not authorize');
    expect(await readStore()).toEqual(before);
  });
});

describe('photo preparation replaces a durable sibling without losing originals', () => {
  async function photoDraft() {
    const draft = await startDraft('PreTrip', 'template-1', 'mut-repair');
    return enqueuePtiPhoto(draft, 'walk_around', 'tires', 'file:///camera/original.heic');
  }

  it('commits prepared bytes under the same photo and command identity and clears failed-photo state', async () => {
    const draft = await photoDraft();
    const original = draft.photos[0];
    await mutateStore((store) => {
      store.drafts.PreTrip.photos[0].status = 'failed';
      store.drafts.PreTrip.photos[0].error = 'Needs preparation.';
    });
    const commands = await listDraftCommands(draft.key);
    const repaired = await replacePtiPhoto(draft, original.id, original.localUri, 'file:///cache/prepared.jpg');
    expect(repaired.photos[0]).toMatchObject({
      id: original.id, sectionKey: original.sectionKey, itemKey: original.itemKey, status: 'queued', error: null,
    });
    expect(repaired.photos[0].localUri).not.toBe(original.localUri);
    expect(repaired.photos[0].localUri).toContain('-repair-');
    expect(nativeState.files.has(original.localUri)).toBe(true);
    expect(nativeState.files.has(repaired.photos[0].localUri)).toBe(true);
    expect(nativeState.deleted).toEqual([]);
    expect(await listDraftCommands(draft.key)).toEqual(commands);
  });

  it('a failed metadata commit deletes only the uncommitted prepared sibling', async () => {
    const draft = await photoDraft();
    const original = draft.photos[0];
    const before = await readStore();
    nativeState.failNextWrite = true;
    await expect(replacePtiPhoto(draft, original.id, original.localUri, 'file:///cache/prepared.jpg'))
      .rejects.toThrow('SQLite write failed.');
    expect(await readStore()).toEqual(before);
    expect([...nativeState.files]).toEqual([original.localUri]);
    expect(nativeState.deleted).toHaveLength(1);
    expect(nativeState.deleted[0]).not.toBe(original.localUri);
  });

  it('a stale original URI cannot overwrite a replacement that already won', async () => {
    const draft = await photoDraft();
    const original = draft.photos[0];
    const winner = await replacePtiPhoto(draft, original.id, original.localUri, 'file:///cache/winner.jpg');
    const winnerFiles = [...nativeState.files];
    await expect(replacePtiPhoto(draft, original.id, original.localUri, 'file:///cache/stale.jpg'))
      .rejects.toThrow(/photo changed/);
    expect((await activeDraft('PreTrip'))?.photos).toEqual(winner.photos);
    expect([...nativeState.files]).toEqual(winnerFiles);
    expect(nativeState.deleted).toHaveLength(1);
    expect(winnerFiles).not.toContain(nativeState.deleted[0]);
  });

  it('signing while the prepared file copies wins over the late replacement', async () => {
    const draft = await photoDraft();
    const signed = await stagePtiSignature(draft, 'file:///camera/signature.png');
    const original = signed.photos[0];
    const savedFiles = [...nativeState.files];
    let releaseCopy!: () => void;
    let enteredCopy!: () => void;
    const copied = new Promise<void>((resolve) => { enteredCopy = resolve; });
    nativeState.copyHook = async () => {
      enteredCopy();
      await new Promise<void>((resolve) => { releaseCopy = resolve; });
    };
    const pending = replacePtiPhoto(signed, original.id, original.localUri, 'file:///cache/late.jpg');
    const rejection = expect(pending).rejects.toThrow(/already signed/);
    await copied;
    await queuePtiSubmission(signed, null);
    releaseCopy();
    await rejection;
    expect((await activeDraft('PreTrip'))?.photos).toEqual(signed.photos);
    expect([...nativeState.files]).toEqual(savedFiles);
    expect(nativeState.deleted).toHaveLength(1);
    expect(savedFiles).not.toContain(nativeState.deleted[0]);
  });
});
