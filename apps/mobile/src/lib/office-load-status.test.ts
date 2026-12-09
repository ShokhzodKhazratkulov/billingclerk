import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from './actor-scope';
import { updateOfficeLoadStatus } from './office-load-status';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./api', () => ({ apiRequest: request }));
const actor = { userId: 'operator', orgId: 'org-one' };
beforeEach(() => { request.mockReset(); bindActorScope(actor); });

describe('office status updates', () => {
  it('sends only the status through the governed load endpoint', async () => {
    request.mockResolvedValue({ id: 'load-one' });
    await updateOfficeLoadStatus(actor, 'load-one', 'Delivered');
    expect(request).toHaveBeenCalledWith('/api/loads', expect.anything(), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: '{"id":"load-one","status":"Delivered"}',
    });
  });

  it('rejects a stale workspace before writing', async () => {
    bindActorScope({ ...actor, orgId: 'org-two' });
    await expect(updateOfficeLoadStatus(actor, 'load-one', 'InTransit')).rejects.toThrow('workspace changed');
    expect(request).not.toHaveBeenCalled();
  });

  it('requires a refresh when the workspace changes during the request', async () => {
    request.mockImplementation(async () => {
      bindActorScope(null);
      return { id: 'load-one' };
    });
    await expect(updateOfficeLoadStatus(actor, 'load-one', 'Pending')).rejects.toThrow('Refresh');
  });
});
