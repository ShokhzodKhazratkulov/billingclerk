import type { MobileTripWorkStop } from '@billingclerk/shared/mobile/trip-work-contract';
import type { MobileTripRouteReady } from '@billingclerk/shared/mobile/trip-route-contract';
import type { RoutePin } from './route-camera';

export interface TripMapPin extends RoutePin {
  id: string;
  label: string;
  sequence: number;
}

/** A stop marker exists only when both coordinates are finite and in range. */
export function tripMapPins(stops: readonly MobileTripWorkStop[]): TripMapPin[] {
  return stops.flatMap((stop) => {
    const lat = stop.latitude;
    const lng = stop.longitude;
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      return [];
    }
    return [{
      id: stop.id,
      kind: stop.purpose?.toLowerCase().includes('deliver')
        ? 'delivery' as const
        : 'pickup' as const,
      label: stop.name,
      sequence: stop.sequence,
      lngLat: [lng, lat] as [number, number],
    }];
  });
}

export interface TripRouteLineFeatureCollection {
  type: 'FeatureCollection';
  features: {
    type: 'Feature';
    id: string;
    properties: { lineId: string };
    geometry: {
      type: 'LineString';
      coordinates: [number, number][];
    };
  }[];
}

/** Convert only server-validated road lines into the MapLibre source shape. */
export function tripRouteLineFeatures(
  route: MobileTripRouteReady | null
): TripRouteLineFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (route?.lines ?? []).map((line) => ({
      type: 'Feature',
      id: line.id,
      properties: { lineId: line.id },
      geometry: { type: 'LineString', coordinates: line.coordinates },
    })),
  };
}

/**
 * Add only the road geometry's extrema to camera input. This frames anchors
 * and road bends without copying up to 50k provider coordinates into camera
 * state on every render.
 */
export function tripMapCameraPins(
  stops: readonly MobileTripWorkStop[],
  route: MobileTripRouteReady | null
): RoutePin[] {
  const stopPins = tripMapPins(stops);
  if (!route || route.lines.length === 0) return stopPins;
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const line of route.lines) {
    for (const [longitude, latitude] of line.coordinates) {
      west = Math.min(west, longitude);
      east = Math.max(east, longitude);
      south = Math.min(south, latitude);
      north = Math.max(north, latitude);
    }
  }
  if (![west, east, south, north].every(Number.isFinite)) return stopPins;
  return [
    ...stopPins,
    { kind: 'pickup', lngLat: [west, south] },
    { kind: 'delivery', lngLat: [east, north] },
  ];
}
