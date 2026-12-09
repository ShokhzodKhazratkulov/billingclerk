import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const network = vi.hoisted(() => ({ body: null as unknown, calls: [] as { path: string; init: RequestInit }[] }));
vi.mock('@/lib/api', () => ({ apiRequest: async (path: string, schema: z.ZodType, init: RequestInit) => {
  network.calls.push({ path, init });
  return schema.parse(network.body);
} }));
const { authorizePtiReopen } = await import('./pti-reopen-transport');

beforeEach(() => { network.calls = []; network.body = null; });

describe('durable PTI reopen protocol', () => {
  it('POSTs the original mutation identity and accepts a stable server replacement', async () => {
    network.body = { ok: true, inspection: null, replacementClientMutationId: 'server-replacement', photos: [] };
    expect(await authorizePtiReopen('original-request')).toEqual(network.body);
    expect(network.calls).toEqual([{ path: '/api/mobile/v1/pti/reopen', init: {
      method: 'POST', body: JSON.stringify({ clientMutationId: 'original-request' }),
    } }]);
  });

  it('accepts authoritative inspection and per-photo receipts', async () => {
    network.body = { ok: true, inspection: { id: 'accepted', extraProjection: true },
      replacementClientMutationId: null, photos: [{ id: 'server-photo', clientMutationId: 'stable-photo-id' }] };
    expect(await authorizePtiReopen('original')).toMatchObject({ inspection: { id: 'accepted' },
      replacementClientMutationId: null, photos: [{ id: 'server-photo', clientMutationId: 'stable-photo-id' }] });
  });

  it.each([
    { ok: true, inspection: null, replacementClientMutationId: null, photos: [] },
    { ok: true, inspection: { id: 'accepted' }, replacementClientMutationId: 'another', photos: [] },
    { ok: true, inspection: null, replacementClientMutationId: 'invalid id', photos: [] },
    { ok: true, inspection: null, replacementClientMutationId: 'new', photos: [{ id: 'photo', clientMutationId: 'photo-key' }] },
    { ok: true, inspection: null, replacementClientMutationId: 'new' },
  ])('fails closed on contradictory or incomplete permission: %j', async (body) => {
    network.body = body;
    await expect(authorizePtiReopen('original')).rejects.toThrow();
  });
});
