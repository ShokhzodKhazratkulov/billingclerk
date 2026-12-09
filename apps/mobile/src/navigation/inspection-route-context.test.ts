import { describe, expect, it } from 'vitest';
import { parseInspectionScope } from './inspection-route-context';

describe('inspection Trip route scope', () => {
  it('preserves an exact all-three scope', () => {
    expect(
      parseInspectionScope({
        tripId: 'trip-1',
        stopId: 'stop-2',
        movementId: 'movement-3',
      })
    ).toEqual({
      kind: 'trip',
      tripScope: {
        tripId: 'trip-1',
        stopId: 'stop-2',
        movementId: 'movement-3',
      },
    });
  });

  it('keeps a route with no Trip parameters in direct-load mode', () => {
    expect(parseInspectionScope({})).toEqual({ kind: 'direct', tripScope: null });
  });

  it.each([
    { tripId: 'trip-1' },
    { tripId: 'trip-1', stopId: 'stop-2' },
    { stopId: 'stop-2', movementId: 'movement-3' },
    { tripId: '', stopId: 'stop-2', movementId: 'movement-3' },
  ])('fails closed on a partial or blank scope: %o', (params) => {
    expect(parseInspectionScope(params)).toEqual({ kind: 'invalid', tripScope: null });
  });
});
