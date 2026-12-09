import { describe, expect, it } from 'vitest';
import { directWorkFixture, tripFixture } from '../../test/trip-work-fixture';
import {
  currentTrips,
  directWorkSummary,
  onboardMovements,
  tripCapacity,
  tripNextAction,
  tripStopProgress,
  tripStopWork,
} from './trip-work';

describe('native Trip presentation contract', () => {
  it('summarizes only active Direct work without inventing unknown pay or COD', () => {
    const known = directWorkFixture();
    expect(directWorkSummary([known])).toEqual({
      activeCount: 1,
      confirmedPayCents: 45_000,
      codDueCents: 12_550,
    });
    expect(
      directWorkSummary([{ ...known, driverPayCents: null }]).confirmedPayCents
    ).toBeNull();
    expect(
      directWorkSummary([
        { ...known, cod: { ...known.cod, amountDueCents: null } },
      ]).codDueCents
    ).toBeNull();
  });

  it('shows every current Trip and sorts the executing plan first', () => {
    const inProgress = tripFixture();
    const released = {
      ...tripFixture(),
      id: 'trip-2',
      tripNumber: 'TRIP-1002',
      status: 'Released' as const,
    };
    expect(currentTrips([released, inProgress]).map((trip) => trip.id)).toEqual([
      'trip-1',
      'trip-2',
    ]);
  });

  it('separates the current stop from the next remaining stop', () => {
    const progress = tripStopProgress(tripFixture());
    expect(progress.current?.id).toBe('stop-hub');
    expect(progress.next?.id).toBe('stop-end');
  });

  it('orders delivery work before pickup work at a mixed stop', () => {
    const work = tripStopWork(tripFixture(), 'stop-hub');
    expect(work.deliveries.map((task) => task.movement.id)).toEqual([
      'movement-delivery',
    ]);
    expect(work.pickups.map((task) => task.movement.id)).toEqual([
      'movement-pickup',
    ]);
    expect(work.deliveries[0].evidence.inspection?.vehicleId).toBe('vehicle-1');
    expect(work.deliveries[0].evidence.photoCount).toBe(0);
  });

  it('chooses the delivery as the exact next action before the pickup', () => {
    expect(tripNextAction(tripFixture())).toMatchObject({
      label: 'Deliver 2024 Ford F-150',
      stopId: 'stop-hub',
    });
  });

  it('surfaces reserved ReadyForPickup as a dispatch conflict, not a pickup', () => {
    const trip = tripFixture();
    const movements = trip.movements.map((movement) =>
      movement.id === 'movement-delivery'
        ? { ...movement, status: 'Delivered' as const }
        : { ...movement, status: 'ReadyForPickup' as const }
    );
    expect(tripNextAction({ ...trip, movements })).toMatchObject({
      label: 'Pickup needs dispatch · 2023 Honda Accord',
      stopId: 'stop-hub',
    });
  });

  it('never implies that a released Trip was acknowledged', () => {
    const released = {
      ...tripFixture(),
      status: 'Released' as const,
      driverAcknowledgedAt: null,
    };
    expect(tripNextAction(released).label).toBe('Acknowledge Trip');
    expect(
      tripNextAction({
        ...released,
        driverAcknowledgedAt: '2026-08-23T00:00:00.000Z',
      }).label
    ).toBe('Start Trip');
  });

  it('surfaces a reassigned child load before suggesting custody work', () => {
    const trip = tripFixture();
    const loads = trip.loads.map((load) =>
      load.id === 'load-1'
        ? { ...load, assignmentMatchesTripDriver: false }
        : load
    );
    expect(tripNextAction({ ...trip, loads }).label).toBe(
      'Load assignment needs dispatch · 2024 Ford F-150'
    );
  });

  it('counts only physically onboard movement states toward capacity', () => {
    const trip = tripFixture();
    expect(onboardMovements(trip).map((movement) => movement.id)).toEqual([
      'movement-delivery',
    ]);
    expect(tripCapacity(trip)).toEqual({ usedUnits: 1, nominalUnits: 8 });
  });
});
