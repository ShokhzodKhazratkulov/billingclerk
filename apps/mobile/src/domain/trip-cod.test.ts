import { describe, expect, it } from 'vitest';
import { tripFixture } from '../../test/trip-work-fixture';
import { tripMovementAction } from './trip-execution-ui';
import { tripStopWork } from './trip-work';
import { codPromptForRoute, collectionPromptConflict, tripCodPrompt } from './trip-cod';

const scope = {
  tripId: 'trip-1',
  stopId: 'stop-hub',
  movementId: 'movement-delivery',
};

describe('offline Trip COD prompt', () => {
  it('uses exact integer-cents exposure from the authenticated work snapshot', () => {
    const prompt = tripCodPrompt(tripFixture(), 'load-1', scope, true, 'driver-1');
    expect(prompt).toMatchObject({
      loadId: 'load-1',
      maxCollectibleCents: 12_550,
      canReport: true,
    });
    expect(Number.isSafeInteger(prompt?.maxCollectibleCents)).toBe(true);
  });

  it('preserves the client capability gate while offline', () => {
    expect(tripCodPrompt(tripFixture(), 'load-1', scope, false, 'driver-1')?.canReport).toBe(
      false
    );
  });

  it('fails closed for a sibling load, stop, or movement', () => {
    expect(tripCodPrompt(tripFixture(), 'load-2', scope, true, 'driver-1')).toBeNull();
    expect(
      tripCodPrompt(
        tripFixture(),
        'load-1',
        { ...scope, stopId: 'stop-end' },
        true,
        'driver-1',
      )
    ).toBeNull();
    expect(
      tripCodPrompt(
        tripFixture(),
        'load-1',
        { ...scope, movementId: 'movement-pickup' },
        true,
        'driver-1',
      )
    ).toBeNull();
  });

  it('prompts only on the final VIN of a multi-VIN COD load', () => {
    const fixture = tripFixture();
    const first = fixture.movements[0];
    const sibling = {
      ...first,
      id: 'movement-delivery-2',
      vehicleId: 'vehicle-2',
      vehicle: { ...first.vehicle, id: 'vehicle-2' },
    };
    const twoVin = { ...fixture, movements: [first, sibling] };

    expect(tripCodPrompt(twoVin, 'load-1', scope, true, 'driver-1')).toBeNull();
    const afterFirstDelivery = {
      ...twoVin,
      movements: twoVin.movements.map((movement) =>
        movement.id === first.id
          ? { ...movement, status: 'Delivered' as const }
          : movement
      ),
    };
    expect(
      tripCodPrompt(
        afterFirstDelivery,
        'load-1',
        { ...scope, movementId: sibling.id },
        true,
        'driver-1',
      )
    ).toMatchObject({ canReport: true, loadId: 'load-1' });
  });

  it('lets an earlier VIN deliver without COD and prompts on the final VIN', () => {
    const fixture = tripFixture();
    const signedLoads = fixture.loads.map((load) =>
      load.id === 'load-1'
        ? {
            ...load,
            inspections: load.inspections.map((inspection) => ({
              ...inspection,
              deliverySignedAt: '2026-08-24T10:00:00.000Z',
            })),
          }
        : load
    );
    const task = tripStopWork({ ...fixture, loads: signedLoads }, 'stop-hub')
      .deliveries[0];

    expect(
      tripMovementAction(task, {
        stopReached: true,
        codEligible: false,
        codQueued: false,
      })
    ).toEqual({
      kind: 'command',
      command: 'deliver_movement',
      label: 'Record delivery',
    });
    expect(
      tripMovementAction(task, {
        stopReached: true,
        codEligible: true,
        codQueued: false,
      })
    ).toEqual({ kind: 'cod', label: 'Report COD collection' });
  });
});

describe('Trip COD prompt source boundary', () => {
  const genericPrompt = tripCodPrompt(tripFixture(), 'load-1', scope, true, 'driver-1');

  it('ignores a successful generic load prompt when the Trip movement is wrong', () => {
    const wrongScopePrompt = tripCodPrompt(
      tripFixture(),
      'load-1',
      { ...scope, movementId: 'movement-pickup' },
      true,
      'driver-1',
    );
    expect(genericPrompt?.canReport).toBe(true);
    expect(wrongScopePrompt).toBeNull();
    expect(
      codPromptForRoute({
        routeScopePresent: true,
        routeScopeInvalid: false,
        snapshotPrompt: wrongScopePrompt,
        genericPrompt,
      })
    ).toBeNull();
  });

  it('fails closed for partial Trip scope even if the generic GET succeeded', () => {
    expect(
      codPromptForRoute({
        routeScopePresent: false,
        routeScopeInvalid: true,
        snapshotPrompt: null,
        genericPrompt,
      })
    ).toBeNull();
  });

  it('keeps the generic prompt available for an unscoped Direct load', () => {
    expect(
      codPromptForRoute({
        routeScopePresent: false,
        routeScopeInvalid: false,
        snapshotPrompt: null,
        genericPrompt,
      })
    ).toBe(genericPrompt);
  });
});

it('COP prompts at its final pickup and retains unknown due without implying zero', () => {
  const trip = tripFixture();
  const movement = trip.movements[0];
  const pickup = { ...scope, stopId: movement.pickupStopId, movementId: movement.id };
  const copTrip = { ...trip, loads: trip.loads.map((load) => ({ ...load, cod: { ...load.cod, paymentMethod: 'COP' as const, collectionStage: 'Pickup' as const, payer: 'Pickup payer', instrument: 'cash', amountDueCents: null } })), movements: [{ ...movement, status: 'Planned' as const }] };
  expect(tripCodPrompt(copTrip, movement.loadId, pickup, true, 'driver-1')).toMatchObject({ collectionStage: 'Pickup', paymentMethod: 'COP', payer: 'Pickup payer', maxCollectibleCents: null });
  expect(tripCodPrompt(copTrip, movement.loadId, { ...pickup, stopId: movement.deliveryStopId }, true, 'driver-1')).toBeNull();
});

describe('existing collection authority', () => {
  function withReport() {
    const trip = tripFixture();
    trip.loads[0].cod.collection = {
      id: 'report-1', driverId: 'driver-1', amountCents: 12_550, outcome: 'full',
      note: 'Check accepted', collectedOn: '2026-09-11', reportedAt: '2026-09-11T10:00:00Z',
      acknowledgedAt: null, tripScope: scope, collectionStage: 'Delivery',
      paymentInstrument: 'check', paymentReference: 'check-81', collectedAt: '2026-09-11T09:00:00Z',
    };
    return trip;
  }

  it('keeps same-driver exact-stage exact-stop evidence and instrument when amending', () => {
    const prompt = tripCodPrompt(withReport(), 'load-1', scope, true, 'driver-1');
    expect(prompt).toMatchObject({ canReport: true, existing: { driverId: 'driver-1', paymentInstrument: 'check', paymentReference: 'check-81', collectedAt: '2026-09-11T09:00:00Z' } });
    expect(collectionPromptConflict(prompt!, 'driver-1', scope)).toBeNull();
  });

  it.each(['driver', 'stage', 'trip', 'stop', 'movement', 'direct'] as const)('retains %s-conflicting evidence without offering another collection', (changed) => {
    const trip = withReport();
    const report = trip.loads[0].cod.collection!;
    if (changed === 'driver') report.driverId = 'previous-driver';
    if (changed === 'stage') report.collectionStage = 'Pickup';
    if (changed === 'trip') report.tripScope = { ...scope, tripId: 'other-trip' };
    if (changed === 'stop') report.tripScope = { ...scope, stopId: 'other-stop' };
    if (changed === 'movement') report.tripScope = { ...scope, movementId: 'other-movement' };
    if (changed === 'direct') report.tripScope = null;
    const prompt = tripCodPrompt(trip, 'load-1', scope, true, 'driver-1');
    expect(prompt).toMatchObject({ canReport: false, existing: { amountCents: 12_550, driverId: report.driverId } });
    expect(collectionPromptConflict(prompt!, 'driver-1', scope)).toContain('Contact dispatch');
  });

  it('refuses an unbound driver or a load reassigned away from the Trip driver', () => {
    expect(tripCodPrompt(withReport(), 'load-1', scope, true, null)?.canReport).toBe(false);
    const trip = withReport();
    trip.loads[0].assignmentMatchesTripDriver = false;
    expect(tripCodPrompt(trip, 'load-1', scope, true, 'driver-1')).toBeNull();
  });

  it('does not advance a movement using another driver’s report even when a local report is queued', () => {
    const trip = withReport();
    trip.loads[0].cod.collection!.driverId = 'previous-driver';
    trip.loads[0].inspections[0].deliverySignedAt = '2026-09-11T10:00:00Z';
    const task = tripStopWork(trip, scope.stopId).deliveries[0];
    expect(tripMovementAction(task, {
      stopReached: true, driverId: 'driver-current', codEligible: true, codQueued: true,
    })).toMatchObject({ kind: 'disabled', label: 'Collection needs dispatch', reason: expect.stringContaining('another driver or stop') });
    expect(tripMovementAction(task, {
      stopReached: true, driverId: 'previous-driver', codEligible: true, codQueued: false,
    })).toMatchObject({ kind: 'command', command: 'deliver_movement' });
  });

  it('Direct reports require Direct scope and keep historical COD stage compatibility only', () => {
    const prompt = tripCodPrompt(withReport(), 'load-1', scope, true, 'driver-1')!;
    expect(collectionPromptConflict(prompt, 'driver-1', null)).toContain('another stop or assignment');
    prompt.existing!.tripScope = null;
    delete prompt.existing!.collectionStage;
    expect(collectionPromptConflict(prompt, 'driver-1', null)).toBeNull();
    prompt.paymentMethod = 'COP';
    prompt.collectionStage = 'Pickup';
    expect(collectionPromptConflict(prompt, 'driver-1', null)).toContain('different collection stage');
  });
});
