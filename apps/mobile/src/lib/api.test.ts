/**
 * The deadline is not opt-in any more.
 *
 * `api-timeout.test.ts` asserts the deadline BEHAVES; this file asserts that
 * `apiRequest` — the name the whole sync engine imports — is the function that
 * has it. It used to be the raw one: `lib/workflow.ts`,
 * `offline/driver-outbox-sync.ts` and `lib/operations.ts` all went out
 * unbounded, so one half-open socket wedged every queue behind them.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { isTransportFailure } from '@/offline/transport-failures';
// `vi.mock` is hoisted above every import by Vitest, so this import sees the
// mocked `./auth-client` regardless of where the mock call is written.
import { apiRequest, apiRequestWithDeadline } from './api';

vi.mock('./auth-client', () => ({
  apiOrigin: 'https://example.test',
  authClient: { getCookie: () => '' },
}));

const schema = z.object({ value: z.string() });

/** A server that accepts the connection and never answers — a captive portal,
 *  a half-open LTE socket. This is the failure the deadline exists for. */
function neverAnswers() {
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      );
    });
  });
}

describe('apiRequest is the deadlined entry point', () => {
  it('apiRequest aborts at the deadline', async () => {
    vi.useFakeTimers();
    try {
      neverAnswers();
      const pending = apiRequest('/api/mobile/v1/loads', schema);
      const assertion = expect(pending).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(12_000);
      await assertion;
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('the abort classifies as a transport failure, so the queue retries', async () => {
    vi.useFakeTimers();
    try {
      neverAnswers();
      const pending = apiRequest('/api/tma/delay', schema).catch(
        (cause: unknown) => cause
      );
      await vi.advanceTimersByTimeAsync(12_000);
      // A bare "Aborted" would classify as a hard failure, and a hard failure
      // does not retry — the queued command would die on the hang.
      expect(isTransportFailure(await pending)).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('is the SAME function as apiRequestWithDeadline', () => {
    // The alias is what makes the deadline non-optional: there is no unbounded
    // `apiRequest` left for a new call site to reach for.
    expect(apiRequest).toBe(apiRequestWithDeadline);
  });

  it('still rejects a path that is not root-relative /api/', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('fetch must not be reached');
    });
    try {
      await expect(
        apiRequest('https://evil.test/api/loads', schema)
      ).rejects.toThrow('API path must be a root-relative /api/ path.');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('honours a caller that brought its own signal', async () => {
    // The deadline must not silently replace an abort the caller owns.
    const caller = new AbortController();
    let seen: AbortSignal | null | undefined;
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      seen = init?.signal;
      return { ok: true, status: 200, json: async () => ({ value: 'live' }) };
    });
    try {
      await apiRequest('/api/mobile/v1/loads', schema, {
        signal: caller.signal,
      });
      expect(seen).toBe(caller.signal);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
