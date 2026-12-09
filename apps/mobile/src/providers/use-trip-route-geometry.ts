import { useQuery } from '@tanstack/react-query';
import { mobileTripRouteGeometrySchema } from '@/lib/trip-route-geometry-schema';
import { cachedApiRequest } from '@/offline/snapshot';

export interface TripRouteGeometryIdentity {
  userId: string;
  orgId: string;
  tripId: string;
  tripVersion: number;
}

export function tripRouteGeometrySnapshotKey(
  identity: TripRouteGeometryIdentity
): string {
  return JSON.stringify([
    'trip-route-geometry',
    identity.userId,
    identity.orgId,
    identity.tripId,
    identity.tripVersion,
  ]);
}

export function tripRouteGeometryPath(
  tripId: string,
  tripVersion: number
): string {
  return `/api/mobile/v1/trips/${encodeURIComponent(tripId)}/route?version=${tripVersion}`;
}

export function fetchTripRouteGeometry(identity: TripRouteGeometryIdentity) {
  return cachedApiRequest(
    tripRouteGeometrySnapshotKey(identity),
    tripRouteGeometryPath(identity.tripId, identity.tripVersion),
    mobileTripRouteGeometrySchema,
    { cache: 'no-store' }
  );
}

export function useTripRouteGeometry(
  identity: TripRouteGeometryIdentity | null
) {
  return useQuery({
    queryKey: identity
      ? [
          'mobile-trip-route-geometry',
          identity.userId,
          identity.orgId,
          identity.tripId,
          identity.tripVersion,
        ]
      : ['mobile-trip-route-geometry', 'disabled'],
    queryFn: () => {
      if (!identity) throw new Error('Driver Trip identity is required.');
      return fetchTripRouteGeometry(identity);
    },
    enabled: identity !== null,
    // The endpoint pays for provider geometry. One exact user/org/Trip/version
    // key fetches once; only a new Trip version is an automatic reroute.
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
