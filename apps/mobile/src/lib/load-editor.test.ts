import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { createOperationalLoad as createForActor, fetchLoadEditor, updateOperationalLoad as updateForActor } from './load-editor';
import { bindActorScope } from './actor-scope';
import type { LoadEditorWriteBody } from './load-editor-contract';
const actor = { userId: 'operator-1', orgId: 'org-1' };
const createOperationalLoad = (body: LoadEditorWriteBody) => createForActor(body, actor);
const updateOperationalLoad = (body: LoadEditorWriteBody) => updateForActor(body, actor);
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiRequest: request }));

beforeEach(() => { request.mockReset(); bindActorScope(actor); });

describe('operational load transport', () => {
  it('locks the reference only when a create request is actually sent', async () => {
    const lock = vi.fn();
    request.mockResolvedValueOnce({ load: { id: 'existing' }, customers: [] });
    await createForActor({ loadNumber: 'EXISTING' }, actor, lock);
    expect(lock).not.toHaveBeenCalled();
    request.mockImplementationOnce(async () => {
      expect(lock).not.toHaveBeenCalled();
      return { load: null, customers: [] };
    }).mockImplementationOnce(async () => {
      expect(lock).toHaveBeenCalledOnce();
      return { id: 'new' };
    });
    await createForActor({ loadNumber: 'NEW' }, actor, lock);
  });
  it('refuses a delayed create after the operator switches workspaces', async () => {
    let release!: (value: unknown) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const result = createOperationalLoad({ loadNumber: 'REF-1' });
    bindActorScope({ userId: actor.userId, orgId: 'org-2' });
    release({ load: null, customers: [] });
    await expect(result).rejects.toThrow('workspace changed');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('refuses a stale form before any update request', async () => {
    bindActorScope({ userId: 'other-operator', orgId: actor.orgId });
    await expect(updateOperationalLoad({ id: 'load-1', origin: 'Miami' })).rejects.toThrow('workspace changed');
    expect(request).not.toHaveBeenCalled();
  });
  it('uses a precisely encoded reference lookup before every POST', async () => {
    request.mockResolvedValueOnce({ load: null, customers: [] }).mockResolvedValueOnce({ id: 'saved' });
    await expect(createOperationalLoad({ loadNumber: ' REF / 1 ', customerName: 'Broker' })).resolves.toEqual({ kind: 'saved', id: 'saved' });
    expect(request.mock.calls[0][0]).toBe('/api/mobile/v1/loads/editor?loadNumber=REF+%2F+1');
    expect(request.mock.calls[1][0]).toBe('/api/loads');
    expect(JSON.parse(request.mock.calls[1][2].body)).toEqual({ loadNumber: 'REF / 1', customerName: 'Broker' });
  });

  it('does not POST or fabricate success when a reference already exists', async () => {
    const load = { id: 'other', loadNumber: 'REF-1' };
    request.mockResolvedValue({ load, customers: [] });
    await expect(createOperationalLoad({ loadNumber: 'REF-1' })).resolves.toEqual({ kind: 'existing', load });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not POST if the preflight read fails', async () => {
    request.mockRejectedValue(new Error('Offline'));
    await expect(createOperationalLoad({ loadNumber: 'REF-1' })).rejects.toThrow('Offline');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('recovers a lost create response by reference on the next attempt', async () => {
    request.mockResolvedValueOnce({ load: null, customers: [] }).mockRejectedValueOnce(new Error('Timeout'));
    await expect(createOperationalLoad({ loadNumber: 'REF-1' })).rejects.toThrow('Timeout');
    request.mockResolvedValueOnce({ load: { id: 'saved', loadNumber: 'REF-1' }, customers: [] });
    await expect(createOperationalLoad({ loadNumber: 'REF-1' })).resolves.toMatchObject({ kind: 'existing', load: { id: 'saved' } });
    expect(request.mock.calls.filter((call) => call[2]?.method === 'POST')).toHaveLength(1);
  });

  it('checks the exact reference after a duplicate race, and preserves unrelated 409 errors', async () => {
    const conflict = new ApiRequestError(409, 'Credit limit blocked');
    request.mockResolvedValueOnce({ load: null }).mockRejectedValueOnce(conflict).mockResolvedValueOnce({ load: null });
    await expect(createOperationalLoad({ loadNumber: 'REF-1' })).rejects.toBe(conflict);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('requires a reference and uses the governed sparse PATCH unchanged', async () => {
    await expect(createOperationalLoad({ loadNumber: ' ' })).rejects.toThrow('reference');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValue({ id: 'load-1' });
    await updateOperationalLoad({ id: 'load-1', driverId: '' });
    expect(request).toHaveBeenCalledWith('/api/loads', expect.anything(), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"id":"load-1","driverId":""}',
    });
  });

  it('uses only the scoped editor endpoint for customer search', async () => {
    request.mockResolvedValue({ load: null, customers: [] });
    await fetchLoadEditor({ customerQuery: 'A & B' });
    expect(request.mock.calls[0][0]).toBe('/api/mobile/v1/loads/editor?customerQuery=A+%26+B');
  });
});
