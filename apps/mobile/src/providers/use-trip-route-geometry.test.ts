import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchTripRouteGeometry,
  tripRouteGeometryPath,
  tripRouteGeometrySnapshotKey,
  useTripRouteGeometry,
} from './use-trip-route-geometry';

const mocks = vi.hoisted(() => ({
  cachedApiRequest: vi.fn(),
  useQuery: vi.fn((options: unknown) => options),
}));
vi.mock('@/offline/snapshot', () => ({
  cachedApiRequest: mocks.cachedApiRequest,
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.useQuery }));

const identity = {
  userId: 'user-a',
  orgId: 'org-a',
  tripId: 'trip / a',
  tripVersion: 7,
};

beforeEach(() => {
  mocks.cachedApiRequest.mockReset();
  mocks.useQuery.mockClear();
});

describe('native Trip geometry transport identity', () => {
  it('keys durable geometry by user, organization, Trip, and exact version', () => {
    expect(tripRouteGeometrySnapshotKey(identity)).toBe(
      '["trip-route-geometry","user-a","org-a","trip / a",7]'
    );
    expect(tripRouteGeometrySnapshotKey({ ...identity, orgId: 'org-b' })).not.toBe(
      tripRouteGeometrySnapshotKey(identity)
    );
    expect(tripRouteGeometrySnapshotKey({ ...identity, tripVersion: 8 })).not.toBe(
      tripRouteGeometrySnapshotKey(identity)
    );
  });

  it('encodes the Trip id and disables the device HTTP cache', async () => {
    mocks.cachedApiRequest.mockResolvedValue({ data: null });
    expect(tripRouteGeometryPath(identity.tripId, identity.tripVersion)).toBe(
      '/api/mobile/v1/trips/trip%20%2F%20a/route?version=7'
    );
    await fetchTripRouteGeometry(identity);
    expect(mocks.cachedApiRequest).toHaveBeenCalledWith(
      tripRouteGeometrySnapshotKey(identity),
      '/api/mobile/v1/trips/trip%20%2F%20a/route?version=7',
      expect.anything(),
      { cache: 'no-store' }
    );
  });

  it('fetches paid geometry once per exact version key', () => {
    useTripRouteGeometry(identity);

    expect(mocks.useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: [
          'mobile-trip-route-geometry',
          'user-a',
          'org-a',
          'trip / a',
          7,
        ],
        staleTime: Infinity,
        refetchOnMount: false,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        retry: false,
      })
    );
  });
});
