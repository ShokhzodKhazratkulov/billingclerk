import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { cachedApiRequest } from './snapshot';

/** Simulates a REAL cold launch: the in-memory React Query cache is empty
 *  (fresh process), only the on-disk sqlite snapshot survives, and every
 *  request fails with Expo's offline error. */
const state = vi.hoisted(() => ({ raw: null as string | null, api: vi.fn() }));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async () => state.raw),
    setItem: vi.fn(async (_k: string, v: string) => { state.raw = v; }),
  },
}));
vi.mock('@/lib/api', () => ({
  apiRequestWithDeadline: (...a: unknown[]) => state.api(...a),
}));

class ExpoFetchError extends Error {
  constructor(m: string) { super(`fetch failed: ${m}`); this.name = 'FetchError'; }
}

const schema = z.object({ value: z.string() });

describe('cold launch while offline', () => {
  beforeEach(() => { state.api.mockReset(); });

  it('serves bootstrap AND loads from disk when the process starts with no memory cache', async () => {
    // Session 1: online, snapshot written to disk.
    state.api.mockResolvedValueOnce({ value: 'bootstrap-v1' });
    await cachedApiRequest('user-1:bootstrap', '/api/mobile/v1/bootstrap', schema);
    state.api.mockResolvedValueOnce({ value: 'loads-v1' });
    await cachedApiRequest('user-1:loads', '/api/mobile/v1/loads', schema);

    const disk = state.raw;
    expect(disk).toBeTruthy();

    // Session 2: app was KILLED. Nothing in memory; only `disk` survives.
    state.api.mockRejectedValue(new ExpoFetchError('offline'));

    const bootstrap = await cachedApiRequest(
      'user-1:bootstrap', '/api/mobile/v1/bootstrap', schema
    );
    const loads = await cachedApiRequest(
      'user-1:loads', '/api/mobile/v1/loads', schema
    );

    expect(bootstrap).toMatchObject({ data: { value: 'bootstrap-v1' }, fromCache: true });
    expect(loads).toMatchObject({ data: { value: 'loads-v1' }, fromCache: true });
  });

  it('still fails when there is no snapshot at all (first ever launch, offline)', async () => {
    state.raw = null;
    state.api.mockRejectedValue(new ExpoFetchError('offline'));
    await expect(
      cachedApiRequest('user-1:bootstrap', '/api/mobile/v1/bootstrap', schema)
    ).rejects.toThrow(/fetch failed/);
  });
});
