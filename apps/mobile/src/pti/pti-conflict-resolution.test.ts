import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';
import { requestedPtiEquipmentChanged } from './pti-draft-equipment';

const native = vi.hoisted(() => ({ values: {} as Record<string, string>, deleted: [] as string[] }));
vi.mock('expo-sqlite/kv-store', () => ({ default: {
  getItem: async (key: string) => native.values[key] ?? null,
  setItem: async (key: string, value: string) => { native.values[key] = value; },
  removeItem: async (key: string) => { delete native.values[key]; },
} }));
vi.mock('expo-file-system', () => {
  class Entry {
    uri: string; exists = true;
    constructor(...parts: (string | { uri: string })[]) { this.uri = parts.map(part => typeof part === 'string' ? part : part.uri).join('/'); }
    create() {} copy() {} delete() { native.deleted.push(this.uri); }
  }
  return { Directory: Entry, File: Entry, Paths: { document: { uri: 'file:///documents' } } };
});
vi.mock('@/inspection/store', () => ({ readStore: async () => ({ sessions: {}, commands: {} }) }));
vi.mock('@/offline/driver-outbox-store', () => ({ readDriverOutbox: async () => ({ intents: {} }) }));
vi.mock('@/offline/trip-outbox-store', () => ({ readTripOutbox: async () => ({ intents: {} }) }));
vi.mock('@/offline/operations-outbox', () => ({ operationsOutboxSummary: async () => ({ pending: 0, blocked: 0 }) }));
vi.mock('@/external-inspection/external-inspection-outbox', () => ({ externalInspectionPendingCount: async () => 0 }));

const repo = await import('./pti-repository');
const { collectRetiredPtiDrafts } = await import('./pti-recovery');
const { assertSignOutSafe, assertWorkspaceSwitchSafe, readWorkspaceSwitchBacklog } = await import('@/providers/workspace-switch-gate');
const scope = { userId: 'driver-1', orgId: 'org-1' };
const rig = { truckId: 'truck-a', trailerId: 'trailer-a', tripId: 'trip-a', equipmentLabel: 'Rig A', shiftDate: '2026-09-11', timeZone: 'UTC', reportContext: { purpose: 'routine' as const } };

beforeEach(() => { native.values = {}; native.deleted = []; bindActorScope(scope); });

async function signedReport() {
  const draft = await repo.startDraft('PreTrip', 'template', 'report-a', rig);
  const answered = await repo.saveDraftAnswer(draft, 'cab', 'horn', { result: 'Fail', severity: 'Minor', note: 'Horn is weak' });
  const photo = await repo.enqueuePtiPhoto(answered, 'cab', 'horn', 'file:///horn.jpg');
  const signed = await repo.stagePtiSignature(photo, 'file:///signature.png');
  const queued = await repo.queuePtiSubmission(signed, null);
  const submit = (await repo.listDraftCommands(queued.key)).find(command => command.kind === 'submit-inspection')!;
  return { queued, submit };
}

describe('explicit retained PTI conflict resolution', () => {
  it('resolves a moved duplicate by identity, preserves evidence through GC and releases both exit gates', async () => {
    const { queued, submit } = await signedReport();
    await repo.deferPtiCommand(submit.id, { status: 'blocked', errorCode: 'occurrence_completed', error: 'Another report completed this period.' });
    await repo.startDraft('PreTrip', 'template', 'report-b', { ...rig, reportContext: { purpose: 'beforeLoading', operation: { kind: 'load', id: 'load-b' } } });
    await expect(assertSignOutSafe(scope)).rejects.toThrow('saved item');
    await expect(assertWorkspaceSwitchSafe(scope)).rejects.toThrow('saved item');
    const key = await repo.resolvePtiOccurrenceConflict('PreTrip:report-a', 'report-a');
    expect(key).toBe('PreTrip:report-a');
    expect(await repo.loadDraftForSync(key)).toMatchObject({ clientMutationId: queued.clientMutationId, signatureUri: queued.signatureUri, answers: queued.answers, photos: queued.photos, occurrenceConflictResolvedAt: expect.any(String), retiredAt: expect.any(String) });
    expect((await repo.listDraftCommands(key)).every(command => command.status === 'cancelled')).toBe(true);
    expect(await collectRetiredPtiDrafts()).toBe(0);
    expect(await repo.discardDraftKeyIfFullySynced(key)).toBe(false);
    expect(native.deleted).toEqual([]);
    expect(await readWorkspaceSwitchBacklog(scope)).toMatchObject({ ptiItems: 0 });
    await expect(assertSignOutSafe(scope)).resolves.toBeUndefined();
    await expect(assertWorkspaceSwitchSafe(scope)).resolves.toBeUndefined();
    expect(await repo.loadLastAcknowledgedPti('PreTrip')).toBeNull();
    expect((await repo.activeDraft('PreTrip'))?.clientMutationId).toBe('report-b');
  });

  it('moves an active conflict to retained history, is repeatable and survives the next routine draft', async () => {
    const { submit } = await signedReport();
    await repo.deferPtiCommand(submit.id, { status: 'blocked', errorCode: 'occurrence_completed', error: 'Already completed.' });
    expect(await repo.resolvePtiOccurrenceConflict('PreTrip', 'report-a')).toBe('PreTrip:report-a');
    expect(await repo.resolvePtiOccurrenceConflict('PreTrip', 'report-a')).toBe('PreTrip:report-a');
    await repo.startDraft('PreTrip', 'template', 'report-b', rig);
    expect(await repo.loadDraftForSync('PreTrip:report-a')).not.toBeNull();
    expect(native.deleted).toEqual([]);
  });

  it.each(['network_error', 'server_error', 'authentication_required'])('refuses an ambiguous %s failure without changing evidence or exit protection', async (code) => {
    const { submit } = await signedReport();
    await repo.deferPtiCommand(submit.id, { status: 'blocked', errorCode: code, error: 'Sending failed.' });
    await expect(repo.resolvePtiOccurrenceConflict('PreTrip', 'report-a')).rejects.toThrow('Only a report refused');
    expect((await repo.listDraftCommands('PreTrip')).find(command => command.id === submit.id)?.status).toBe('blocked');
    await expect(assertSignOutSafe(scope)).rejects.toThrow('saved item');
    expect(native.deleted).toEqual([]);
  });

  it('refuses a stale report identity and an in-flight command', async () => {
    const { submit } = await signedReport();
    await repo.deferPtiCommand(submit.id, { status: 'blocked', errorCode: 'occurrence_completed', error: 'Already completed.' });
    await expect(repo.resolvePtiOccurrenceConflict('PreTrip', 'wrong-id')).rejects.toThrow('changed');
    const photo = (await repo.listDraftCommands('PreTrip')).find(command => command.kind === 'upload-photo')!;
    await repo.claimPtiCommand(photo.id);
    await expect(repo.resolvePtiOccurrenceConflict('PreTrip', 'report-a')).rejects.toThrow('sending');
    expect(native.deleted).toEqual([]);
  });
});

describe('selected equipment is part of PTI draft identity', () => {
  it.each([{ truckId: 'truck-b' }, { trailerId: 'trailer-b' }, { tripId: 'trip-b' }])('replaces an empty draft for changed equipment %j', async (change) => {
    const first = await repo.startDraft('PreTrip', 'template-a', 'report-a', rig);
    const selected = { ...rig, ...change, id: 'rig-b' };
    expect(requestedPtiEquipmentChanged(first, 'rig-b', [selected])).toBe(true);
    const next = await repo.startDraft('PreTrip', 'template-b', 'report-b', selected);
    expect(next).toMatchObject({ clientMutationId: 'report-b', templateId: 'template-b', ...change });
    expect(requestedPtiEquipmentChanged(next, 'rig-b', [selected])).toBe(false);
  });

  it('preserves unfinished evidence until explicit discard, then starts the selected rig', async () => {
    const draft = await repo.startDraft('PreTrip', 'template', 'report-a', rig);
    await repo.saveDraftAnswer(draft, 'cab', 'horn', { result: 'Fail', severity: 'Minor', note: 'Horn is weak' });
    const selected = { ...rig, truckId: 'truck-b' };
    await expect(repo.startDraft('PreTrip', 'template', 'report-b', selected)).rejects.toThrow('Inspection history');
    expect((await repo.activeDraft('PreTrip'))?.truckId).toBe('truck-a');
    expect(native.deleted).toEqual([]);
    await expect(repo.startOverStalePtiDraft('PreTrip', 'stale-id')).rejects.toThrow('changed');
    expect(await repo.startOverStalePtiDraft('PreTrip', 'report-a')).toBe(true);
    expect((await repo.startDraft('PreTrip', 'template', 'report-b', selected)).truckId).toBe('truck-b');
  });

  it('retains the signed rig A evidence and commands when opening rig B for the same routine context', async () => {
    const { queued } = await signedReport();
    const next = await repo.startDraft('PreTrip', 'template', 'report-b', { ...rig, truckId: 'truck-b' });
    expect(next.truckId).toBe('truck-b');
    expect(await repo.loadDraftForSync('PreTrip:report-a')).toMatchObject({ truckId: 'truck-a', signatureUri: queued.signatureUri, answers: queued.answers });
    expect(await repo.pendingDraftKeys()).toContain('PreTrip:report-a');
    expect(native.deleted).toEqual([]);
  });

  it('masks a requested rig that is no longer assigned, and preserves generic resume routes', () => {
    expect(requestedPtiEquipmentChanged(rig, 'missing-rig', [{ ...rig, id: 'rig-a' }])).toBe(true);
    expect(requestedPtiEquipmentChanged(rig, undefined, [{ ...rig, id: 'rig-a' }])).toBe(false);
  });
});
