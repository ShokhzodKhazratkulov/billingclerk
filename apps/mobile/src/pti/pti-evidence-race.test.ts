import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';
import type { PtiDraft } from './pti-store';

const native = vi.hoisted(() => ({
  values: {} as Record<string, string>, files: new Set<string>(), deleted: [] as string[],
  pausedSource: '', copiedDestination: '', started: null as (() => void) | null,
  barrier: null as Promise<void> | null,
}));
vi.mock('expo-sqlite/kv-store', () => ({ default: {
  getItem: async (key: string) => native.values[key] ?? null,
  setItem: async (key: string, value: string) => { native.values[key] = value; },
  removeItem: async (key: string) => { delete native.values[key]; },
} }));
vi.mock('expo-file-system', () => {
  class Entry {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) { this.uri = parts.map(part => typeof part === 'string' ? part : part.uri).join('/'); }
  }
  class Directory extends Entry {
    get exists() { return true; }
    create() {}
    delete() {
      native.deleted.push(this.uri);
      for (const uri of native.files) if (uri.startsWith(`${this.uri}/`)) native.files.delete(uri);
    }
  }
  class File extends Entry {
    get exists() { return native.files.has(this.uri); }
    async copy(destination: File) {
      if (this.uri === native.pausedSource) {
        native.copiedDestination = destination.uri;
        native.started?.();
        await native.barrier;
      }
      native.files.add(destination.uri);
    }
    delete() { native.deleted.push(this.uri); native.files.delete(this.uri); }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///documents' } } };
});

const repo = await import('./pti-repository');
const { replacePtiPhoto } = await import('./pti-evidence');
const { mutateStore } = await import('./pti-store');
const rig = { truckId: 'rig-A', trailerId: null, tripId: null, equipmentLabel: 'Rig A', shiftDate: '2026-09-11', timeZone: 'UTC' };
const source = 'file:///paused-evidence.png';
const writers = [
  { name: 'signature', write: (draft: PtiDraft) => repo.stagePtiSignature(draft, source) },
  { name: 'photo', write: (draft: PtiDraft) => repo.enqueuePtiPhoto(draft, 'cab', 'horn', source) },
  { name: 'photo replacement', write: (draft: PtiDraft) => replacePtiPhoto(draft, draft.photos[0].id, draft.photos[0].localUri, source) },
];

beforeEach(() => {
  native.values = {}; native.files.clear(); native.deleted = []; native.pausedSource = '';
  native.copiedDestination = ''; native.started = null; native.barrier = null;
  bindActorScope({ userId: 'driver', orgId: 'carrier' });
});

function pauseCopy() {
  let release!: () => void;
  const started = new Promise<void>(resolve => { native.started = resolve; });
  native.barrier = new Promise<void>(resolve => { release = resolve; });
  native.pausedSource = source;
  return { started, release };
}

async function draftWithEvidence(id: string, truckId: string) {
  const draft = await repo.startDraft('PreTrip', 'template', id, { ...rig, truckId });
  const answered = await repo.saveDraftAnswer(draft, 'cab', 'horn', { result: 'Fail', severity: 'Minor', note: `${truckId} horn` });
  const photo = await repo.enqueuePtiPhoto(answered, 'cab', 'horn', `file:///${id}.jpg`);
  return repo.stagePtiSignature(photo, `file:///${id}.png`);
}

describe('asynchronous PTI evidence belongs to its original request', () => {
  it.each(writers)('rejects delayed $name after real history discard and rig replacement, cleaning only its orphan', async ({ write }) => {
    const original = await draftWithEvidence('report-A', 'rig-A');
    const copy = pauseCopy();
    const pending = write(original);
    await copy.started;
    // This is the same keyed identity-checked resolver used by Inspection history.
    expect(await repo.startOverStalePtiDraft(original.key, original.clientMutationId)).toBe(true);
    const replacement = await draftWithEvidence('report-B', 'rig-B');
    const replacementCommands = await repo.listDraftCommands('PreTrip');
    const deletionCount = native.deleted.length;
    copy.release();
    await expect(pending).rejects.toThrow(/inspection.*changed|photo changed/i);
    expect(await repo.activeDraft('PreTrip')).toEqual(replacement);
    expect(await repo.listDraftCommands('PreTrip')).toEqual(replacementCommands);
    expect(native.files.has(replacement.signatureUri!)).toBe(true);
    expect(native.files.has(replacement.photos[0].localUri)).toBe(true);
    expect(native.deleted.slice(deletionCount)).toEqual([native.copiedDestination]);
    expect(native.files.has(native.copiedDestination)).toBe(false);
  });

  it.each(writers)('rejects delayed $name after the same request is submitted', async ({ write }) => {
    const draft = await draftWithEvidence('report-A', 'rig-A');
    const copy = pauseCopy();
    const pending = write(draft);
    await copy.started;
    const submitted = await repo.queuePtiSubmission(draft, null);
    const commands = await repo.listDraftCommands(draft.key);
    const deletionCount = native.deleted.length;
    copy.release();
    await expect(pending).rejects.toThrow(/already signed|photo changed/i);
    expect(await repo.loadDraftForSync(draft.key)).toEqual(submitted);
    expect(await repo.listDraftCommands(draft.key)).toEqual(commands);
    expect(native.deleted.slice(deletionCount)).toEqual([native.copiedDestination]);
    expect(native.files.has(submitted.signatureUri!)).toBe(true);
  });

  it.each(writers)('rejects delayed $name after its draft is retired', async ({ write }) => {
    const draft = await draftWithEvidence('report-A', 'rig-A');
    const copy = pauseCopy();
    const pending = write(draft);
    await copy.started;
    await mutateStore(store => { store.drafts[draft.key].retiredAt = '2026-09-11T12:00:00.000Z'; });
    const retired = await repo.loadDraftForSync(draft.key);
    const deletionCount = native.deleted.length;
    copy.release();
    await expect(pending).rejects.toThrow(/inspection.*changed|photo changed/i);
    expect(await repo.loadDraftForSync(draft.key)).toEqual(retired);
    expect(native.deleted.slice(deletionCount)).toEqual([native.copiedDestination]);
    expect(native.files.has(draft.signatureUri!)).toBe(true);
  });

  it('refuses stale photo removal against a new inspection without touching the new files', async () => {
    const original = await draftWithEvidence('report-A', 'rig-A');
    await repo.startOverStalePtiDraft(original.key, original.clientMutationId);
    const replacement = await draftWithEvidence('report-B', 'rig-B');
    const deletionCount = native.deleted.length;
    await expect(repo.removePtiPhoto(original, replacement.photos[0].id)).rejects.toThrow(/inspection.*changed/i);
    expect(await repo.activeDraft('PreTrip')).toEqual(replacement);
    expect(native.deleted).toHaveLength(deletionCount);
  });
});
