import { describe, expect, it } from 'vitest';
import { routeCamera, routePins } from './route-camera';

const chicago = { lat: 41.8781, lng: -87.6298 };
const dallas = { lat: 32.7767, lng: -96.797 };

describe('routePins', () => {
  it('builds pickup and delivery pins in LngLat order from valid pairs', () => {
    expect(
      routePins({
        originLat: chicago.lat,
        originLng: chicago.lng,
        destLat: dallas.lat,
        destLng: dallas.lng,
      })
    ).toEqual([
      { kind: 'pickup', lngLat: [chicago.lng, chicago.lat] },
      { kind: 'delivery', lngLat: [dallas.lng, dallas.lat] },
    ]);
  });

  it('drops a pin when either half of its pair is missing or garbage', () => {
    // A half-geocoded load must not draw a pin at (0, x) or (x, 0).
    expect(
      routePins({
        originLat: chicago.lat,
        originLng: null,
        destLat: Number.NaN,
        destLng: dallas.lng,
      })
    ).toEqual([]);
    expect(
      routePins({
        originLat: 91,
        originLng: chicago.lng,
        destLat: dallas.lat,
        destLng: -181,
      })
    ).toEqual([]);
  });

  it('keeps the delivery pin when only the destination geocoded', () => {
    expect(
      routePins({
        originLat: null,
        originLng: null,
        destLat: dallas.lat,
        destLng: dallas.lng,
      })
    ).toEqual([{ kind: 'delivery', lngLat: [dallas.lng, dallas.lat] }]);
  });
});

describe('routeCamera', () => {
  const pair = routePins({
    originLat: chicago.lat,
    originLng: chicago.lng,
    destLat: dallas.lat,
    destLng: dallas.lng,
  });

  it('renders nothing without a single valid pin', () => {
    expect(routeCamera([])).toEqual({ kind: 'empty' });
  });

  it('fits bounds around a two-pin lane with min/max corners', () => {
    const camera = routeCamera(pair);
    expect(camera.kind).toBe('bounds');
    if (camera.kind !== 'bounds') return;
    // Flat [west, south, east, north] — MapLibre's LngLatBounds order.
    expect(camera.bounds).toEqual([
      Math.min(chicago.lng, dallas.lng),
      Math.min(chicago.lat, dallas.lat),
      Math.max(chicago.lng, dallas.lng),
      Math.max(chicago.lat, dallas.lat),
    ]);
    // Padding must be present or a pin sits under the card's rounded corner.
    expect(camera.padding.top).toBeGreaterThan(0);
  });

  it('fits every Trip stop instead of silently framing only the first two', () => {
    const camera = routeCamera([
      ...pair,
      { kind: 'pickup', lngLat: [-122.4194, 37.7749] },
    ]);
    expect(camera.kind).toBe('bounds');
    if (camera.kind !== 'bounds') return;
    expect(camera.bounds).toEqual([
      -122.4194,
      Math.min(chicago.lat, dallas.lat),
      Math.max(chicago.lng, dallas.lng),
      Math.max(chicago.lat, dallas.lat),
    ]);
  });

  it('centers a single pin at city zoom', () => {
    const camera = routeCamera([pair[0]]);
    expect(camera).toEqual({
      kind: 'center',
      center: [chicago.lng, chicago.lat],
      zoom: 8,
    });
  });

  it('collapses a same-city pair to a center view, never zero-area bounds', () => {
    const camera = routeCamera([
      { kind: 'pickup', lngLat: [chicago.lng, chicago.lat] },
      {
        kind: 'delivery',
        lngLat: [chicago.lng + 0.00001, chicago.lat - 0.00001],
      },
    ]);
    expect(camera.kind).toBe('center');
  });
});
