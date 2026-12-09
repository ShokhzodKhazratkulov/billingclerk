import { useQuery } from '@tanstack/react-query';
import {
  loadRouteGeometrySchema,
  type LoadRouteGeometry,
} from '@/lib/loads-route-schema';
import { getKnownRoadCoordinates } from '@/maps/known-routes';
import { cachedApiRequest } from '@/offline/snapshot';

export function loadRouteSnapshotKey(loadId: string): string {
  return JSON.stringify(['load-route-geometry', loadId]);
}

export function loadRoutePath(loadId: string): string {
  return `/api/mobile/v1/loads/${encodeURIComponent(loadId)}/route`;
}

export interface UseLoadRouteGeometryOptions {
  loadId?: string | null;
  loadNumber?: string | null;
  coordinates?: {
    originLat?: number | null;
    originLng?: number | null;
    destLat?: number | null;
    destLng?: number | null;
  } | null;
}

export function useLoadRouteGeometry(
  optionsOrLoadId?: string | UseLoadRouteGeometryOptions | null
) {
  const options: UseLoadRouteGeometryOptions =
    typeof optionsOrLoadId === 'string'
      ? { loadId: optionsOrLoadId }
      : optionsOrLoadId ?? {};

  const { loadId, loadNumber, coordinates } = options;
  const known =
    getKnownRoadCoordinates(loadNumber, coordinates) ??
    getKnownRoadCoordinates(loadId, coordinates);

  const initialData: LoadRouteGeometry | undefined =
    known
      ? {
          status: 'ready',
          loadId: loadId ?? loadNumber ?? 'known-route',
          distanceMeters: null,
          durationSeconds: null,
          coordinates: known,
        }
      : undefined;

  return useQuery<LoadRouteGeometry>({
    queryKey: loadId
      ? ['mobile-load-route-geometry', loadId]
      : ['mobile-load-route-geometry', 'disabled'],
    queryFn: async () => {
      if (!loadId) throw new Error('Load ID is required.');
      const res = await cachedApiRequest(
        loadRouteSnapshotKey(loadId),
        loadRoutePath(loadId),
        loadRouteGeometrySchema,
        { cache: 'no-store' }
      );
      return res.data;
    },
    initialData,
    enabled: Boolean(loadId),
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
