import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';
import { ApiRequestError } from '@/lib/api-error';
import type { ExternalInspectionAttestationInput } from '@billingclerk/shared/external-inspection/contract';
import { enqueueExternalInspectionAttestation, externalInspectionPendingCount,
  readExternalInspectionOutbox, retryExternalInspectionOutbox,
  syncExternalInspectionOutbox, nextExternalInspectionRetryAt } from './external-inspection-outbox';
const state = vi.hoisted(() => ({ store: new Map<string, string>(), api: vi.fn() }));
vi.mock('expo-sqlite/kv-store', () => ({ default: {
  getItem: async (key: string) => state.store.get(key) ?? null,
  setItem: async (key: string, value: string) => { state.store.set(key, value); },
} }));
vi.mock('@/lib/api', () => ({ apiRequestWithDeadline: (...args: unknown[]) => state.api(...args) }));
const actor = { userId: 'u1', orgId: 'o1' };
const input: ExternalInspectionAttestationInput = {
  requestId: 'external-123', loadId: 'l1', providerId: 'carpool', policyVersion: 1,
  response: 'submitted', reason: null, occurredAt: '2026-09-11T13:00:00.000Z',
  vehicleIds: ['v1'], vehicleIdentities: [{ id: 'v1', vin: null }],
  location: { status: 'unavailable', lat: null, lng: null, accuracyM: null, fixedAt: null },
};
const receipt = { id: 'a1', response: 'submitted', receivedAt: '2026-09-11T13:01:00.000Z', replayed: false };
beforeEach(() => { state.store.clear(); state.api.mockReset(); state.api.mockResolvedValue(receipt); bindActorScope(actor); });
describe('external inspection durable answers', () => {
  it('persists before send and deduplicates the same request', async () => {
    await enqueueExternalInspectionAttestation(input); await enqueueExternalInspectionAttestation(input);
    expect(await externalInspectionPendingCount()).toBe(1); expect(state.api).not.toHaveBeenCalled();
    expect(await syncExternalInspectionOutbox('auth1')).toEqual({ completed: 1, pending: 0 });
    expect(state.api).toHaveBeenCalledOnce(); expect((await readExternalInspectionOutbox()).entries[0].receipt).toEqual(receipt);
  });
  it('backs off a queued answer until its physical delivery arrives', async () => {
    state.api.mockRejectedValueOnce(new ApiRequestError(409, 'Delivery pending', { code: 'delivery_pending' }));
    await enqueueExternalInspectionAttestation(input); await syncExternalInspectionOutbox('auth1');
    expect((await readExternalInspectionOutbox()).entries[0].status).toBe('retryable');
    expect(await nextExternalInspectionRetryAt()).not.toBeNull();
    await syncExternalInspectionOutbox('auth1'); expect(state.api).toHaveBeenCalledOnce();
    await retryExternalInspectionOutbox(); await syncExternalInspectionOutbox('auth1');
    const bodies = state.api.mock.calls.map((call) => JSON.parse(call[2].body));
    expect(bodies).toEqual([input, input]);
  });
  it('keeps unknown network outcomes and replays the original identity', async () => {
    state.api.mockRejectedValueOnce(new Error('Connection lost'));
    await enqueueExternalInspectionAttestation(input); await syncExternalInspectionOutbox('auth1');
    expect(await externalInspectionPendingCount()).toBe(1);
    await retryExternalInspectionOutbox(); await syncExternalInspectionOutbox('auth1');
    expect(state.api.mock.calls[0][2].body).toBe(state.api.mock.calls[1][2].body);
  });
  it('does not drain another actor, and files an in-flight receipt under its original actor', async () => {
    const other = { userId: 'u2', orgId: 'o2' };
    await enqueueExternalInspectionAttestation(input);
    await enqueueExternalInspectionAttestation({ ...input, requestId: 'external-456', loadId: 'l2' });
    state.api.mockImplementationOnce(async () => { bindActorScope(other); return receipt; });
    await syncExternalInspectionOutbox('auth1');
    expect(state.api).toHaveBeenCalledOnce();
    expect(await externalInspectionPendingCount()).toBe(0);
    expect(await externalInspectionPendingCount(actor)).toBe(1);
    expect((await readExternalInspectionOutbox(actor)).entries[0].status).toBe('done');
  });
  it('holds a definite scope refusal instead of dropping the evidence or spinning', async () => {
    state.api.mockRejectedValueOnce(new ApiRequestError(409, 'Vehicle changed', { code: 'vehicle_scope_changed' }));
    await enqueueExternalInspectionAttestation(input); await syncExternalInspectionOutbox('auth1');
    await syncExternalInspectionOutbox('auth1');
    expect(state.api).toHaveBeenCalledOnce(); expect(await externalInspectionPendingCount()).toBe(1);
    expect((await readExternalInspectionOutbox()).entries[0].status).toBe('needs_attention');
  });
  it('allows an explicit corrected answer after a named refusal and retains the rejected evidence', async () => {
    state.api.mockRejectedValueOnce(new ApiRequestError(409, 'Vehicle changed', { code: 'vehicle_scope_changed' }));
    await enqueueExternalInspectionAttestation(input); await syncExternalInspectionOutbox('auth1');
    const corrected = { ...input, requestId: 'external-corrected', vehicleIdentities: [{ id: 'v1', vin: '1HGCM82633A004352' }] };
    await enqueueExternalInspectionAttestation(corrected, input.requestId);
    expect(await syncExternalInspectionOutbox('auth1')).toEqual({ completed: 1, pending: 0 });
    const entries = (await readExternalInspectionOutbox()).entries;
    expect(entries[0]).toMatchObject({ input, status: 'superseded', supersededByRequestId: corrected.requestId, refusalCode: 'vehicle_scope_changed' });
    expect(entries[1].status).toBe('done');
  });
  it('cannot replace an ambiguous request even when the driver submits another answer', async () => {
    state.api.mockRejectedValueOnce(new Error('Connection lost'));
    await enqueueExternalInspectionAttestation(input); await syncExternalInspectionOutbox('auth1');
    await expect(enqueueExternalInspectionAttestation({ ...input, requestId: 'external-corrected' }, input.requestId)).rejects.toThrow('finish sending');
    expect((await readExternalInspectionOutbox()).entries).toHaveLength(1);
  });
  it('fails loudly on corrupt storage without replacing the original evidence', async () => {
    const key = actorScopedKey('haulspan.external-inspection.outbox.v1', actor);
    state.store.set(key, '{broken');
    await expect(readExternalInspectionOutbox()).rejects.toThrow('Keep the app installed');
    expect(state.store.get(key)).toBe('{broken');
  });
});
