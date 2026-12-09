import { describe, expect, it } from 'vitest';
import { tripFixture } from '../../test/trip-work-fixture';
import {
  tripMapCameraPins,
  tripMapPins,
  tripRouteLineFeatures,
} from './trip-route-map-contract';

describe('Trip map pins', () => {
  it('ties each marker to its stop coordinates and sequence', () => {
    expect(tripMapPins(tripFixture().stops)).toEqual([
      expect.objectContaining({ id: 'stop-origin', sequence: 1, lngLat: [-87.6298, 41.8781] }),
      expect.objectContaining({ id: 'stop-hub', sequence: 2, lngLat: [-90.1994, 38.627] }),
      expect.objectContaining({ id: 'stop-end', sequence: 3, lngLat: [-96.797, 32.7767] }),
    ]);
  });

  it('drops a floating marker when either coordinate is absent', () => {
    const stops = tripFixture().stops.map((stop) =>
      stop.id === 'stop-hub' ? { ...stop, longitude: null } : stop
    );
    expect(tripMapPins(stops).map((pin) => pin.id)).toEqual([
      'stop-origin',
      'stop-end',
    ]);
  });
});

describe('Trip road geometry', () => {
  const route = {
    status: 'ready' as const,
    tripId: 'trip-1',
    tripVersion: 4,
    provider: 'mapbox' as const,
    generatedAt: '2026-08-23T12:00:00.000Z',
    lines: [{
      id: 'origin:hub',
      fromPointId: 'stop-origin',
      toPointId: 'stop-hub',
      coordinates: [
        [-87.7, 41.9] as [number, number],
        [-91.2, 39.1] as [number, number],
      ],
    }],
  };

  it('renders each validated server leg as a real LineString', () => {
    expect(tripRouteLineFeatures(route)).toEqual({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        id: 'origin:hub',
        properties: { lineId: 'origin:hub' },
        geometry: {
          type: 'LineString',
          coordinates: [[-87.7, 41.9], [-91.2, 39.1]],
        },
      }],
    });
  });

  it('frames road extrema while retaining all stop pins', () => {
    expect(tripMapCameraPins(tripFixture().stops, route)).toEqual([
      ...tripMapPins(tripFixture().stops),
      { kind: 'pickup', lngLat: [-91.2, 39.1] },
      { kind: 'delivery', lngLat: [-87.7, 41.9] },
    ]);
  });

  it('falls back to stop pins when no road geometry is available', () => {
    expect(tripRouteLineFeatures(null).features).toEqual([]);
    expect(tripMapCameraPins(tripFixture().stops, null)).toEqual(
      tripMapPins(tripFixture().stops)
    );
  });
});
