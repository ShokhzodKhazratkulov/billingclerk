import { describe, expect, it } from 'vitest';
import { mobileTripRouteGeometrySchema } from './trip-route-geometry-schema';

function readyRoute() {
  return {
    status: 'ready' as const,
    tripId: 'trip-1',
    tripVersion: 4,
    provider: 'mapbox' as const,
    generatedAt: '2026-08-23T12:00:00.000Z',
    lines: [{
      id: 'a:b',
      fromPointId: 'a',
      toPointId: 'b',
      coordinates: [
        [-90, 40] as [number, number],
        [-89, 41] as [number, number],
      ],
    }],
  };
}

describe('native Trip route geometry schema', () => {
  it('accepts bounded versioned Mapbox LineStrings', () => {
    expect(mobileTripRouteGeometrySchema.parse(readyRoute())).toEqual(readyRoute());
  });

  it('rejects invalid coordinates and one-point geometry', () => {
    const route = readyRoute();
    expect(() =>
      mobileTripRouteGeometrySchema.parse({
        ...route,
        lines: [{ ...route.lines[0], coordinates: [[-181, 40], [-89, 41]] }],
      })
    ).toThrow();
    expect(() =>
      mobileTripRouteGeometrySchema.parse({
        ...route,
        lines: [{ ...route.lines[0], coordinates: [[-90, 40]] }],
      })
    ).toThrow();
  });

  it('rejects office economics and Mapbox token fields instead of stripping them', () => {
    expect(() =>
      mobileTripRouteGeometrySchema.parse({
        ...readyRoute(),
        economics: { grossCents: 99_00 },
        map: { publicToken: 'pk.must-not-reach-device' },
      })
    ).toThrow();
  });

  it('accepts a typed missing-coordinate fallback with no geometry', () => {
    expect(
      mobileTripRouteGeometrySchema.parse({
        status: 'incomplete',
        tripId: 'trip-1',
        tripVersion: 4,
        reason: 'coordinates_missing',
        missingPointIds: ['stop-2'],
      })
    ).toEqual({
      status: 'incomplete',
      tripId: 'trip-1',
      tripVersion: 4,
      reason: 'coordinates_missing',
      missingPointIds: ['stop-2'],
    });
  });
});
