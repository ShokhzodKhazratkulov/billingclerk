import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiRequestError } from '@/lib/api-error';
import { fetchTripRouteGeometry } from '@/providers/use-trip-route-geometry';
import { cachedApiRequest, isTransportFailure } from './snapshot';

/** The error Expo's `fetch` actually throws on a real device. Expo installs its
 *  own fetch over the global (`expo/src/winter/runtime.native.ts`) unless
 *  `EXPO_PUBLIC_USE_RN_FETCH` is set, which this app never sets — so this, NOT
 *  `TypeError`, is what an offline device produces. Mirrors
 *  `expo/src/winter/fetch/FetchErrors.ts`. */
class ExpoFetchError extends Error {
  constructor(message: string) {
    super(`fetch failed: ${message}`);
    this.name = 'FetchError';
  }
}

const state = vi.hoisted(() => ({
  raw: null as string | null,
  api: vi.fn(),
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async () => state.raw),
    setItem: vi.fn(async (_key: string, value: string) => {
      state.raw = value;
    }),
  },
}));

vi.mock('@/lib/api', () => ({
  apiRequestWithDeadline: (...args: unknown[]) => state.api(...args),
}));

const schema = z.object({ value: z.string() });

describe('offline workspace snapshots', () => {
  beforeEach(() => {
    state.raw = null;
    state.api.mockReset();
  });

  it('persists a validated live response', async () => {
    state.api.mockResolvedValue({ value: 'live' });
    await expect(cachedApiRequest('user-1:loads', '/loads', schema)).resolves.toEqual({
      data: { value: 'live' },
      fromCache: false,
      cachedAt: null,
    });
    expect(state.raw).toContain('"value":"live"');
  });

  it('returns the same user-scoped snapshot when transport is unavailable', async () => {
    state.api.mockResolvedValueOnce({ value: 'live' });
    await cachedApiRequest('user-1:loads', '/loads', schema);
    state.api.mockRejectedValueOnce(new TypeError('Network request failed'));

    await expect(cachedApiRequest('user-1:loads', '/loads', schema)).resolves.toMatchObject({
      data: { value: 'live' },
      fromCache: true,
    });
  });

  it('does not expose another user’s cached workspace', async () => {
    state.api.mockResolvedValueOnce({ value: 'user one' });
    await cachedApiRequest('user-1:loads', '/loads', schema);
    state.api.mockRejectedValueOnce(new TypeError('Network request failed'));

    await expect(
      cachedApiRequest('user-2:loads', '/loads', schema)
    ).rejects.toThrow('Network request failed');
  });

  it('does not hide an authorization failure behind cached workspace data', async () => {
    state.api.mockResolvedValueOnce({ value: 'live' });
    await cachedApiRequest('user-1:loads', '/loads', schema);
    state.api.mockRejectedValueOnce(new ApiRequestError(403, 'Forbidden'));

    await expect(
      cachedApiRequest('user-1:loads', '/loads', schema)
    ).rejects.toThrow('Forbidden');
  });

  it('does not hide an invalid live response behind the last valid snapshot', async () => {
    state.api.mockResolvedValueOnce({ value: 'live' });
    await cachedApiRequest('user-1:loads', '/loads', schema);
    state.api.mockRejectedValueOnce(new z.ZodError([]));

    await expect(
      cachedApiRequest('user-1:loads', '/loads', schema)
    ).rejects.toBeInstanceOf(z.ZodError);
  });

  it('THE REGRESSION: serves the snapshot for an EXPO FetchError, not just TypeError', async () => {
    // Every other case in this file throws `TypeError`, the React Native shape.
    // On a real device Expo's fetch throws `FetchError` instead, so the guard
    // never matched and the snapshot was written-but-never-read — the whole
    // offline feature was dead while this suite stayed green. Owner found it
    // with a physical iPhone in Airplane Mode.
    state.api.mockResolvedValueOnce({ value: 'live' });
    await cachedApiRequest('user-1:loads', '/loads', schema);
    state.api.mockRejectedValueOnce(
      new ExpoFetchError('The Internet connection appears to be offline.')
    );

    await expect(
      cachedApiRequest('user-1:loads', '/loads', schema)
    ).resolves.toMatchObject({ data: { value: 'live' }, fromCache: true });
  });
});

describe('isTransportFailure', () => {
  it('accepts the Expo FetchError shape', () => {
    const thrown = new ExpoFetchError('offline');
    expect(thrown).not.toBeInstanceOf(TypeError);
    expect(isTransportFailure(thrown)).toBe(true);
  });

  it('accepts the exact message the owner saw', () => {
    expect(isTransportFailure(new Error('fetch failed'))).toBe(true);
  });

  it('accepts the React Native TypeError shape', () => {
    expect(isTransportFailure(new TypeError('Network request failed'))).toBe(true);
  });

  it('REFUSES 401/403 — a revocation must never be served from cache', () => {
    expect(isTransportFailure(new ApiRequestError(401, 'Unauthorized'))).toBe(false);
    expect(isTransportFailure(new ApiRequestError(403, 'Forbidden'))).toBe(false);
  });

  it('REFUSES a 500 — the server answered, so it is reachable', () => {
    expect(isTransportFailure(new ApiRequestError(500, 'Server error'))).toBe(false);
  });

  it('REFUSES an unrelated Error and non-Error throws', () => {
    expect(isTransportFailure(new Error('Invalid response shape'))).toBe(false);
    expect(isTransportFailure('offline')).toBe(false);
    expect(isTransportFailure(null)).toBe(false);
  });
});

describe('offline Trip route geometry', () => {
  const identity = {
    userId: 'user-1',
    orgId: 'org-1',
    tripId: 'trip-1',
    tripVersion: 4,
  };
  const route = {
    status: 'ready' as const,
    tripId: 'trip-1',
    tripVersion: 4,
    provider: 'mapbox' as const,
    generatedAt: '2026-08-23T12:00:00.000Z',
    lines: [{
      id: 'a:b',
      fromPointId: 'a',
      toPointId: 'b',
      coordinates: [[-90, 40], [-89, 41]],
    }],
  };

  it('serves only the same user/org/Trip/version geometry when offline', async () => {
    state.api.mockResolvedValueOnce(route);
    await expect(fetchTripRouteGeometry(identity)).resolves.toMatchObject({
      data: route,
      fromCache: false,
    });
    expect(state.api).toHaveBeenLastCalledWith(
      '/api/mobile/v1/trips/trip-1/route?version=4',
      expect.anything(),
      { cache: 'no-store' }
    );

    state.api.mockRejectedValueOnce(new ExpoFetchError('offline'));
    await expect(fetchTripRouteGeometry(identity)).resolves.toMatchObject({
      data: route,
      fromCache: true,
    });

    state.api.mockRejectedValueOnce(new ExpoFetchError('offline'));
    await expect(
      fetchTripRouteGeometry({ ...identity, tripVersion: 5 })
    ).rejects.toThrow('offline');

    state.api.mockRejectedValueOnce(new ExpoFetchError('offline'));
    await expect(
      fetchTripRouteGeometry({ ...identity, orgId: 'org-2' })
    ).rejects.toThrow('offline');
  });
});
