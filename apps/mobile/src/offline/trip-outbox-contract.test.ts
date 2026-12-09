import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { tripMovementAction } from '@/domain/trip-execution-ui';
import { tripStopWork } from '@/domain/trip-work';
import { tripFixture } from '../../test/trip-work-fixture';
import type { TripExecutionIntent } from './trip-outbox-types';
import {
  classifyTripExecutionFailure,
  effectiveTripWork,
  nextEligibleTripIntent,
  projectedTripVersion,
  projectTripExecution,
  receiptMatchesIntent,
  reviewTripIntentAgainstSnapshot,
  tripIntentMayBeReviewed,
} from './trip-outbox-contract';

function intent(
  command: TripExecutionIntent['command'],
  expectedVersion: number,
  patch: Partial<TripExecutionIntent> = {}
): TripExecutionIntent {
  const id = `${command}-${expectedVersion}`;
  return {
    id,
    dedupeKey: `trip-1:${command}:trip`,
    tripId: 'trip-1',
    loadId: null,
    stopId: null,
    movementId: null,
    command,
    requestId: `ios-trip-${id}`,
    expectedVersion,
    deviceId: 'device-1',
    clientTimestamp: '2026-08-23T12:00:00.000Z',
    location: null,
    captureLocation: false,
    status: 'queued',
    attempts: 0,
    refusalAttempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    reason: null,
    detail: null,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    receipt: null,
    createdAt: `2026-08-23T12:00:0${expectedVersion}.000Z`,
    updatedAt: '2026-08-23T12:00:00.000Z',
    completedAt: null,
    ...patch,
    supersededAt: patch.supersededAt ?? null,
    supersededById: patch.supersededById ?? null,
  };
}

const openGates = {
  pendingInspectionMovementKeys: new Set<string>(),
  pendingCodLoadIds: new Set<string>(),
};

describe('Trip upgrade refusal wire shape', () => {
  const body = { code: 'trip_custody_blocked', details: { reason: 'update_required' } };
  it('recognizes an older terminal row that retained the wrapped custody reason', () => {
    expect(tripIntentMayBeReviewed(intent('pickup_movement', 4, {
      status: 'blocked', errorCode: 'http_409', reason: 'trip_custody_blocked', detail: body,
    }))).toBe(true);
  });

  it.each([
    { status: 503, response: body, expected: 'retryable' },
    { status: 409, response: { code: 'trip_custody_blocked', details: { reason: 'cod_unresolved' } }, expected: 'needs_attention' },
    { status: 409, response: { code: 'trip_custody_blocked', details: 'update_required' }, expected: 'needs_attention' },
    { status: 403, response: body, expected: 'blocked' },
  ])('does not reinterpret $status $expected as a definitive upgrade refusal', ({ status, response, expected }) => {
    const failure = classifyTripExecutionFailure(new ApiRequestError(status, 'Refused', response), 1, 0);
    expect(failure.status).toBe(expected);
    expect(failure.reason).not.toBe('update_required');
    expect(tripIntentMayBeReviewed(intent('pickup_movement', 4, { ...failure }))).toBe(false);
  });
});

describe('native Trip command projection', () => {
  it('chains CAS versions through the contiguous durable prefix', () => {
    const rows = [intent('acknowledge', 4), intent('start', 5)];
    expect(projectedTripVersion('trip-1', 4, rows)).toBe(6);
    expect(projectedTripVersion('trip-1', 4, [rows[1]])).toBe(4);
  });

  it('projects an offline arrival and pickup without mutating the snapshot', () => {
    const trip = tripFixture();
    const rows = [
      intent('arrive_stop', 4, { stopId: 'stop-end' }),
      intent('pickup_movement', 5, {
        loadId: 'load-2',
        movementId: 'movement-pickup',
      }),
    ];
    const effective = effectiveTripWork(trip, rows);
    expect(effective.version).toBe(6);
    expect(effective.stops.find((stop) => stop.id === 'stop-end')?.status).toBe(
      'Arrived'
    );
    expect(
      effective.movements.find((movement) => movement.id === 'movement-pickup')?.status
    ).toBe('PickedUp');
    expect(trip.stops.find((stop) => stop.id === 'stop-end')?.status).toBe('Planned');
  });

  it('does not project through a missing or blocked predecessor', () => {
    const trip = tripFixture();
    const rows = [
      intent('arrive_stop', 4, { stopId: 'stop-end', status: 'blocked' }),
      intent('depart_stop', 5, { stopId: 'stop-end' }),
    ];
    const projected = projectTripExecution(trip, rows);
    expect(projected.version).toBe(4);
    expect(projected.stopStatuses.get('stop-end')).toBe('Planned');
    expect(projected.attention?.status).toBe('blocked');
  });
});

describe('cross-queue eligibility', () => {
  it('never skips a blocked ancestor to send its speculative descendant', () => {
    const blocked = intent('arrive_stop', 4, {
      stopId: 'stop-end',
      status: 'blocked',
      reason: 'stale_version',
    });
    const descendant = intent('depart_stop', 5, { stopId: 'stop-end' });
    expect(
      nextEligibleTripIntent(
        [blocked, descendant],
        openGates,
        new Date('2026-08-23T13:00:00.000Z')
      )
    ).toBeNull();
  });

  it('holds movement closeout behind its exact inspection movement key', () => {
    const row = intent('pickup_movement', 4, {
      loadId: 'load-2',
      movementId: 'movement-pickup',
    });
    expect(
      nextEligibleTripIntent(
        [row],
        {
          ...openGates,
          pendingInspectionMovementKeys: new Set([
            'trip-1:movement-pickup:Pickup',
          ]),
        },
        new Date('2026-08-23T13:00:00.000Z')
      )
    ).toBeNull();
  });

  it('holds delivery behind COD for that load but not a sibling load', () => {
    const row = intent('deliver_movement', 4, {
      loadId: 'load-1',
      movementId: 'movement-delivery',
    });
    expect(
      nextEligibleTripIntent(
        [row],
        { ...openGates, pendingCodLoadIds: new Set(['load-1']) },
        new Date('2026-08-23T13:00:00.000Z')
      )
    ).toBeNull();
    expect(
      nextEligibleTripIntent(
        [row],
        { ...openGates, pendingCodLoadIds: new Set(['load-9']) },
        new Date('2026-08-23T13:00:00.000Z')
      )?.id
    ).toBe(row.id);
  });
});

describe('refusals and reserved vocabulary', () => {
  it('promotes repairable custody refusals to bounded attention', () => {
    const result = classifyTripExecutionFailure(
      new ApiRequestError(409, 'Sign the inspection', {
        reason: 'trip_custody_blocked',
      }),
      1,
      0,
      new Date('2026-08-23T13:00:00.000Z')
    );
    expect(result.status).toBe('needs_attention');
    expect(result.nextAttemptAt).not.toBeNull();
  });

  it('keeps assignment projection conflicts terminal for fresh-plan review', () => {
    const result = classifyTripExecutionFailure(
      new ApiRequestError(409, 'The load assignment changed.', {
        code: 'trip_projection_blocked',
      }),
      1,
      0,
      new Date('2026-08-23T13:00:00.000Z')
    );
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'trip_projection_blocked',
      nextAttemptAt: null,
    });
  });

  it('keeps ReadyForPickup non-actionable until a server transition owns it', () => {
    const fixture = tripFixture();
    const trip = {
      ...fixture,
      movements: fixture.movements.map((movement) =>
        movement.id === 'movement-pickup'
          ? { ...movement, status: 'ReadyForPickup' as const }
          : movement
      ),
    };
    const task = tripStopWork(trip, 'stop-hub').pickups[0];
    expect(task.movement.status).toBe('ReadyForPickup');
    expect(
      tripMovementAction(task, {
        stopReached: true,
        codEligible: false,
        codQueued: false,
      })
    ).toMatchObject({ kind: 'disabled', label: 'Pickup needs dispatch' });
  });

  it('keeps a reassigned child load non-actionable from the fresh snapshot', () => {
    const trip = tripFixture();
    const loads = trip.loads.map((load) =>
      load.id === 'load-2'
        ? { ...load, assignmentMatchesTripDriver: false }
        : load
    );
    const task = tripStopWork({ ...trip, loads }, 'stop-hub').pickups[0];
    expect(
      tripMovementAction(task, {
        stopReached: true,
        codEligible: false,
        codQueued: false,
      })
    ).toMatchObject({ kind: 'disabled', label: 'Pickup needs dispatch' });
  });

  it('rejects a receipt for a different target or version', () => {
    const row = intent('arrive_stop', 4, { stopId: 'stop-end' });
    expect(
      receiptMatchesIntent(
        {
          tripId: 'trip-1',
          tripNumber: 'TRIP-1001',
          status: 'InProgress',
          version: 5,
          effect: 'stop_arrived',
          subjectId: 'stop-end',
        },
        row
      )
    ).toBe(true);
    expect(
      receiptMatchesIntent(
        {
          tripId: 'trip-1',
          tripNumber: 'TRIP-1001',
          status: 'InProgress',
          version: 6,
          effect: 'stop_arrived',
          subjectId: 'stop-other',
        },
        row
      )
    ).toBe(false);
  });

  it('rejects another command effect and an impossible result status', () => {
    const row = intent('arrive_stop', 4, { stopId: 'stop-end' });
    const base = {
      tripId: 'trip-1',
      tripNumber: 'TRIP-1001',
      version: 5,
      subjectId: 'stop-end',
    };
    expect(
      receiptMatchesIntent(
        { ...base, status: 'InProgress', effect: 'stop_departed' },
        row
      )
    ).toBe(false);
    expect(
      receiptMatchesIntent(
        { ...base, status: 'AllDelivered', effect: 'stop_arrived' },
        row
      )
    ).toBe(false);
  });

  it('rejects a spurious subject on a Trip-level receipt', () => {
    expect(
      receiptMatchesIntent(
        {
          tripId: 'trip-1',
          tripNumber: 'TRIP-1001',
          status: 'Released',
          version: 5,
          effect: 'acknowledged',
          subjectId: 'stop-other',
        },
        intent('acknowledge', 4)
      )
    ).toBe(false);
  });
});

describe('terminal generation review', () => {
  it('recognizes only named terminal plan conflicts as reviewable', () => {
    expect(
      tripIntentMayBeReviewed(
        intent('arrive_stop', 4, {
          status: 'blocked',
          reason: 'stale_version',
        })
      )
    ).toBe(true);
    expect(
      tripIntentMayBeReviewed(
        intent('deliver_movement', 4, {
          status: 'needs_attention',
          reason: 'trip_custody_blocked',
        })
      )
    ).toBe(false);
  });

  it('retires an effect already visible in the fresh snapshot', () => {
    const trip = tripFixture();
    const arrived = {
      ...trip,
      version: 6,
      stops: trip.stops.map((stop) =>
        stop.id === 'stop-end'
          ? {
              ...stop,
              status: 'Arrived' as const,
              actualArrivalAt: '2026-08-23T13:00:00.000Z',
            }
          : stop
      ),
    };
    expect(
      reviewTripIntentAgainstSnapshot(
        intent('arrive_stop', 4, { stopId: 'stop-end' }),
        arrived
      )
    ).toMatchObject({ kind: 'satisfied' });
  });

  it('refuses replacement when the exact movement was removed or reassigned', () => {
    const trip = tripFixture();
    const row = intent('pickup_movement', 4, {
      loadId: 'load-2',
      movementId: 'movement-pickup',
    });
    expect(
      reviewTripIntentAgainstSnapshot(row, {
        ...trip,
        movements: trip.movements.filter(
          (movement) => movement.id !== 'movement-pickup'
        ),
      })
    ).toMatchObject({ kind: 'obsolete' });
    expect(
      reviewTripIntentAgainstSnapshot(row, {
        ...trip,
        loads: trip.loads.map((load) =>
          load.id === 'load-2'
            ? { ...load, assignmentMatchesTripDriver: false }
            : load
        ),
      })
    ).toMatchObject({ kind: 'obsolete' });
    expect(
      reviewTripIntentAgainstSnapshot(row, {
        ...trip,
        movements: trip.movements.map((movement) =>
          movement.id === 'movement-pickup'
            ? { ...movement, loadId: 'load-reassigned' }
            : movement
        ),
      })
    ).toMatchObject({ kind: 'obsolete' });
  });
});
