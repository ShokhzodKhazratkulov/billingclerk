import { describe, expect, it } from 'vitest';
import { tripFixture } from '../../test/trip-work-fixture';
import { tripInspectionSubject } from './trip-inspection-subject';

const input = {
  loadId: 'load-1',
  phase: 'Delivery' as const,
  vehicleId: 'vehicle-1',
  tripScope: {
    tripId: 'trip-1',
    stopId: 'stop-hub',
    movementId: 'movement-delivery',
  },
};

describe('Trip inspection subject reauthorization', () => {
  it('resolves only the exact movement vehicle at its phase stop', () => {
    expect(tripInspectionSubject(tripFixture(), input)).toMatchObject({
      identity: input,
      loadNumber: 'L-1001',
      cod: { required: true, amountDueCents: 12_550 },
    });
  });

  it.each([
    { loadId: 'load-2' },
    { vehicleId: 'vehicle-2' },
    { tripScope: { ...input.tripScope, stopId: 'stop-end' } },
    { tripScope: { ...input.tripScope, movementId: 'movement-pickup' } },
  ])('fails closed when one identity is crossed: %o', (patch) => {
    expect(
      tripInspectionSubject(tripFixture(), { ...input, ...patch })
    ).toBeNull();
  });
});
