import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { isTransportFailure } from '@/offline/transport-failures';
// `vi.mock` is hoisted above every import by Vitest, so this import sees the
// mocked `./auth-client` regardless of where the mock call is written.
import { apiRequestWithDeadline } from './api';

vi.mock('./auth-client', () => ({
  apiOrigin: 'https://example.test',
  authClient: { getCookie: () => '' },
}));

const schema = z.object({ value: z.string() });

/**
 * A cold launch while offline hung on the splash screen forever: iOS leaves a
 * socket waiting on a dead network, so an unbounded request never settles,
 * nothing falls back to the snapshot, and the app never starts. A hang is
 * worse than an error — there is no state to recover from.
 */
describe('apiRequest deadline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.unstubAllGlobals();
  });

  it('THE REGRESSION: a request that never settles rejects instead of hanging', async () => {
    // A fetch that resolves only when its signal aborts — an unreachable server.
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        );
      });
    });

    const pending = apiRequestWithDeadline('/api/mobile/v1/bootstrap', schema);
    const assertion = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(12_000);
    await assertion;
  });

  it('the timeout is classified as a transport failure, so the snapshot is served', async () => {
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        );
      });
    });

    const pending = apiRequestWithDeadline('/api/mobile/v1/loads', schema).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(12_000);
    const error = await pending;

    // The whole point: a deadline must look like being offline, not like a
    // bare "Aborted" that no offline path recognizes.
    expect(isTransportFailure(error)).toBe(true);
  });

  it('does not fire for a response that arrives in time', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ value: 'live' }),
    }));

    await expect(
      apiRequestWithDeadline('/api/mobile/v1/loads', schema)
    ).resolves.toEqual({ value: 'live' });
  });

  it('clears its timer on success so a settled request cannot abort later', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ value: 'live' }),
    }));

    await apiRequestWithDeadline('/api/mobile/v1/loads', schema);
    // No pending timers left behind; a leaked one would abort a later request.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still surfaces a real HTTP error rather than a timeout', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'Forbidden' }),
    }));

    await expect(apiRequestWithDeadline('/api/mobile/v1/loads', schema)).rejects.toThrow(
      'Forbidden'
    );
  });
});
