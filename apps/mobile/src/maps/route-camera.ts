/**
 * Pure camera math for the load route preview map. No react-native or
 * MapLibre imports — everything here is testable under plain vitest, and the
 * component stays a thin shell around it.
 *
 * Coordinates come from the server-side geocoder (#326) as nullable floats.
 * They are validated here, not trusted: a pin only renders from a finite,
 * in-range pair, and the map renders nothing at all without at least one
 * valid pin (the map is a progressive enhancement over the text stop rows —
 * it must never replace them or block on their absence).
 */

export type RoutePinKind = 'pickup' | 'delivery';

export interface RoutePin {
  kind: RoutePinKind;
  /** [longitude, latitude] — MapLibre's LngLat order. */
  lngLat: [number, number];
}

export interface RouteCoordinates {
  originLat: number | null;
  originLng: number | null;
  destLat: number | null;
  destLng: number | null;
}

function validPair(
  lat: number | null | undefined,
  lng: number | null | undefined
): [number, number] | null {
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180
  ) {
    return null;
  }
  return [lng, lat];
}

export function routePins(coordinates: RouteCoordinates): RoutePin[] {
  const pins: RoutePin[] = [];
  const origin = validPair(coordinates.originLat, coordinates.originLng);
  const destination = validPair(coordinates.destLat, coordinates.destLng);
  if (origin) pins.push({ kind: 'pickup', lngLat: origin });
  if (destination) pins.push({ kind: 'delivery', lngLat: destination });
  return pins;
}

/** Padding keeps both pins clear of the rounded card edges. */
const BOUNDS_PADDING = { top: 28, right: 28, bottom: 28, left: 28 };

/** A single-pin view: city scale, wide enough to orient without streets. */
const SINGLE_PIN_ZOOM = 8;

/**
 * Two pins geocoded to the same city snap to a single-pin view — a
 * degenerate zero-area bounds would otherwise zoom past the tile set's max.
 */
const SAME_POINT_EPSILON = 0.0001;

export type RouteCameraState =
  | {
      kind: 'bounds';
      /** Flat [west, south, east, north] — MapLibre's LngLatBounds order. */
      bounds: [number, number, number, number];
      padding: typeof BOUNDS_PADDING;
    }
  | { kind: 'center'; center: [number, number]; zoom: number }
  | { kind: 'empty' };

export function routeCamera(pins: readonly RoutePin[]): RouteCameraState {
  if (pins.length === 0) return { kind: 'empty' };
  if (pins.length === 1) {
    return { kind: 'center', center: pins[0].lngLat, zoom: SINGLE_PIN_ZOOM };
  }
  const longitudes = pins.map((pin) => pin.lngLat[0]);
  const latitudes = pins.map((pin) => pin.lngLat[1]);
  const west = Math.min(...longitudes);
  const east = Math.max(...longitudes);
  const south = Math.min(...latitudes);
  const north = Math.max(...latitudes);
  if (
    east - west < SAME_POINT_EPSILON &&
    north - south < SAME_POINT_EPSILON
  ) {
    return { kind: 'center', center: pins[0].lngLat, zoom: SINGLE_PIN_ZOOM };
  }
  return {
    kind: 'bounds',
    bounds: [west, south, east, north],
    padding: BOUNDS_PADDING,
  };
}

/**
 * Mapbox official vector style URLs (streets-v12 for light, dark-v11 for dark).
 */
export const MAPBOX_STYLE_STREETS =
  'https://api.mapbox.com/styles/v1/mapbox/streets-v12';
export const MAPBOX_STYLE_DARK =
  'https://api.mapbox.com/styles/v1/mapbox/dark-v11';

/**
 * OpenFreeMap's keyless public style (fallback when no Mapbox token is configured).
 */
export const ROUTE_MAP_STYLE_URL =
  'https://tiles.openfreemap.org/styles/liberty';

export const ROUTE_MAP_STYLE_URL_DARK =
  'https://tiles.openfreemap.org/styles/dark';

/**
 * Create a Mapbox raster style JSON specification. MapLibre Native does not
 * natively understand the proprietary `mapbox://` URI scheme used by Mapbox
 * vector style sheets, but fully supports the Mapbox Raster Tile API
 * (512x512 retina tiles) using standard Style Spec v8.
 */
export function createMapboxRasterStyle(isDark: boolean, token: string): string {
  const styleId = isDark ? 'dark-v11' : 'streets-v12';
  return JSON.stringify({
    version: 8,
    sources: {
      'mapbox-tiles': {
        type: 'raster',
        tiles: [
          `https://api.mapbox.com/styles/v1/mapbox/${styleId}/tiles/512/{z}/{x}/{y}@2x?access_token=${token}`,
        ],
        tileSize: 512,
        attribution: '© Mapbox © OpenStreetMap contributors',
      },
    },
    layers: [
      {
        id: 'mapbox-tiles-layer',
        type: 'raster',
        source: 'mapbox-tiles',
        minzoom: 0,
        maxzoom: 22,
      },
    ],
  });
}

/**
 * Resolve the vector/raster map style URL or JSON based on color scheme and optional Mapbox token.
 */
export function resolveRouteMapStyle(
  isDark: boolean,
  mapboxToken?: string | null
): { styleUrl: string; isMapbox: boolean } {
  const token =
    mapboxToken?.trim() ||
    process.env.EXPO_PUBLIC_MAPBOX_TOKEN?.trim() ||
    process.env.EXPO_PUBLIC_MAPBOX_PUBLIC_TOKEN?.trim();

  if (token && token.startsWith('pk.')) {
    return {
      styleUrl: createMapboxRasterStyle(isDark, token),
      isMapbox: true,
    };
  }

  return {
    styleUrl: isDark ? ROUTE_MAP_STYLE_URL_DARK : ROUTE_MAP_STYLE_URL,
    isMapbox: false,
  };
}

