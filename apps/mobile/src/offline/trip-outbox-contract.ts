/** Pure decisions for native Trip execution and replay. */
import type { MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import type {
  MobileTripExecutionCommand,
  MobileTripExecutionReceipt,
} from '@billingclerk/shared/mobile/trip-execution-contract';
import {
  mobileTripExecutionOutcomeMatches,
  mobileTripMovementKey,
} from '@billingclerk/shared/mobile/trip-execution-contract';
import {
  classifySyncFailure,
  NEEDS_ATTENTION_REFUSAL_CEILING,
  retryDelayMs,
} from '@/inspection/sync-contract';
import { ApiRequestError } from '@/lib/api-error';
import type { TripExecutionIntent } from './trip-outbox-types';

const ADVANCING = new Set(['queued', 'syncing', 'retryable']);
const VISIBLE_ACTIVE = new Set([
  'queued',
  'syncing',
  'retryable',
  'needs_attention',
  'blocked',
]);
const ELIGIBLE = new Set(['queued', 'retryable', 'needs_attention']);
const REVIEWABLE_TERMINAL_REASONS = new Set([
  'update_required',
  'stale_version',
  'TRIP_CONFLICT',
  'TRIP_REFERENCE_CHANGED',
  'trip_not_found',
  'trip_not_released',
  'trip_not_in_progress',
  'trip_already_acknowledged',
  'stop_not_found',
  'stop_state_conflict',
  'movement_not_found',
  'movement_state_conflict',
  'load_not_in_trip',
  'trip_projection_blocked',
]);

export interface TripExecutionGates {
  pendingInspectionMovementKeys: ReadonlySet<string>;
  pendingCodLoadIds: ReadonlySet<string>;
}

/** A parsed response that cannot be the effect of the command we sent. */
export class TripReceiptMismatchError extends Error {
  constructor() {
    super('Trip action receipt did not match the queued action.');
    this.name = 'TripReceiptMismatchError';
  }
}

export function isLiveTripIntent(intent: TripExecutionIntent): boolean {
  return intent.supersededAt === null;
}

/** The Trip API wraps the custody reason in `details`, beneath its public code. */
function isTripUpgradeRefusal(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const record = body as Record<string, unknown>;
  const code = typeof record.reason === 'string' ? record.reason : record.code;
  if (code !== 'trip_custody_blocked' || !record.details || typeof record.details !== 'object') return false;
  return (record.details as Record<string, unknown>).reason === 'update_required';
}

export function tripIntentMayBeReviewed(intent: TripExecutionIntent): boolean {
  return (
    isLiveTripIntent(intent) &&
    intent.status === 'blocked' &&
    intent.reason !== null &&
    (REVIEWABLE_TERMINAL_REASONS.has(intent.reason) ||
      (intent.errorCode === 'http_409' && isTripUpgradeRefusal(intent.detail)))
  );
}

export type TripIntentReviewDecision =
  | { kind: 'replace' }
  | { kind: 'satisfied'; message: string }
  | { kind: 'obsolete'; message: string };

/** Re-proves a terminal command against one freshly fetched driver snapshot. */
export function reviewTripIntentAgainstSnapshot(
  intent: TripExecutionIntent,
  trip: MobileTripWorkTrip | null
): TripIntentReviewDecision {
  if (!trip || trip.id !== intent.tripId) {
    return { kind: 'obsolete', message: 'This Trip is no longer assigned to you.' };
  }
  if (intent.command === 'acknowledge') {
    if (trip.driverAcknowledgedAt) {
      return { kind: 'satisfied', message: 'The Trip is already acknowledged.' };
    }
    return ['Released', 'InProgress'].includes(trip.status)
      ? { kind: 'replace' }
      : { kind: 'obsolete', message: 'This Trip can no longer be acknowledged.' };
  }
  if (intent.command === 'start') {
    if (trip.actualStartAt || ['InProgress', 'AllDelivered'].includes(trip.status)) {
      return { kind: 'satisfied', message: 'The Trip has already started.' };
    }
    return trip.status === 'Released'
      ? { kind: 'replace' }
      : { kind: 'obsolete', message: 'This Trip can no longer be started.' };
  }
  if (intent.command === 'arrive_stop' || intent.command === 'depart_stop') {
    const stop = trip.stops.find((row) => row.id === intent.stopId);
    if (!stop) {
      return { kind: 'obsolete', message: 'This stop is no longer in the Trip plan.' };
    }
    if (
      intent.command === 'arrive_stop' &&
      (stop.actualArrivalAt || ['Arrived', 'Working', 'Departed'].includes(stop.status))
    ) {
      return { kind: 'satisfied', message: 'Arrival is already recorded.' };
    }
    if (
      intent.command === 'depart_stop' &&
      (stop.actualDepartureAt || stop.status === 'Departed')
    ) {
      return { kind: 'satisfied', message: 'Departure is already recorded.' };
    }
    const applicable = intent.command === 'arrive_stop'
      ? ['Released', 'InProgress'].includes(trip.status) &&
        ['Planned', 'EnRoute'].includes(stop.status)
      : trip.status === 'InProgress' && ['Arrived', 'Working'].includes(stop.status);
    return applicable
      ? { kind: 'replace' }
      : { kind: 'obsolete', message: 'This stop action no longer matches the Trip plan.' };
  }

  const movement = trip.movements.find((row) => row.id === intent.movementId);
  const load = intent.loadId
    ? trip.loads.find((row) => row.id === intent.loadId)
    : null;
  if (
    !movement ||
    !load ||
    !load.assignmentMatchesTripDriver ||
    movement.loadId !== intent.loadId ||
    movement.tripLoadId !== load.tripLoadId
  ) {
    return {
      kind: 'obsolete',
      message: 'This vehicle or load is no longer assigned to this Trip movement.',
    };
  }
  if (
    intent.command === 'pickup_movement' &&
    ['PickedUp', 'OnDeck', 'Delivered'].includes(movement.status)
  ) {
    return { kind: 'satisfied', message: 'Pickup is already recorded.' };
  }
  if (intent.command === 'deliver_movement' && movement.status === 'Delivered') {
    return { kind: 'satisfied', message: 'Delivery is already recorded.' };
  }
  const applicable = intent.command === 'pickup_movement'
    ? trip.status === 'InProgress' &&
      movement.status === 'Planned' &&
      ['Pending', 'InTransit'].includes(load.status)
    : trip.status === 'InProgress' &&
      movement.status === 'PickedUp' &&
      load.status === 'InTransit';
  return applicable
    ? { kind: 'replace' }
    : {
        kind: 'obsolete',
        message: 'This movement action no longer matches the Trip plan.',
      };
}

export function tripIntentDedupeKey(input: {
  tripId: string;
  command: MobileTripExecutionCommand;
  stopId: string | null;
  movementId: string | null;
}): string {
  const target = input.stopId ?? input.movementId ?? 'trip';
  return `${input.tripId}:${input.command}:${target}`;
}

function countsBeyondSnapshot(
  intent: TripExecutionIntent,
  snapshotVersion: number
): boolean {
  if (!isLiveTripIntent(intent)) return false;
  if (intent.status === 'done') {
    return Boolean(intent.receipt && intent.receipt.version > snapshotVersion);
  }
  return ADVANCING.has(intent.status);
}

/** CAS version the next durable command must claim, including unsynced predecessors. */
export function projectedTripVersion(
  tripId: string,
  snapshotVersion: number,
  intents: readonly TripExecutionIntent[]
): number {
  let version = snapshotVersion;
  const candidates = intents
    .filter(
      (intent) =>
        intent.tripId === tripId && countsBeyondSnapshot(intent, snapshotVersion)
    )
    .sort(
      (a, b) =>
        a.expectedVersion - b.expectedVersion ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id)
    );
  for (const intent of candidates) {
    if (intent.expectedVersion < version) continue;
    if (intent.expectedVersion > version) break;
    version = intent.receipt?.version ?? version + 1;
  }
  return version;
}

export interface ProjectedTripExecution {
  version: number;
  status: MobileTripWorkTrip['status'];
  driverAcknowledged: boolean;
  stopStatuses: ReadonlyMap<string, MobileTripWorkTrip['stops'][number]['status']>;
  movementStatuses: ReadonlyMap<
    string,
    MobileTripWorkTrip['movements'][number]['status']
  >;
  pendingCount: number;
  attention: TripExecutionIntent | null;
}

function applyIntent(
  state: {
    status: MobileTripWorkTrip['status'];
    driverAcknowledged: boolean;
    stopStatuses: Map<string, MobileTripWorkTrip['stops'][number]['status']>;
    movementStatuses: Map<
      string,
      MobileTripWorkTrip['movements'][number]['status']
    >;
  },
  intent: TripExecutionIntent
) {
  if (intent.command === 'acknowledge') state.driverAcknowledged = true;
  if (intent.command === 'start') state.status = 'InProgress';
  if (intent.command === 'arrive_stop' && intent.stopId) {
    state.stopStatuses.set(intent.stopId, 'Arrived');
    if (state.status === 'Released') state.status = 'InProgress';
  }
  if (intent.command === 'depart_stop' && intent.stopId) {
    state.stopStatuses.set(intent.stopId, 'Departed');
  }
  if (intent.command === 'pickup_movement' && intent.movementId) {
    state.movementStatuses.set(intent.movementId, 'PickedUp');
  }
  if (intent.command === 'deliver_movement' && intent.movementId) {
    state.movementStatuses.set(intent.movementId, 'Delivered');
    const allDelivered = [...state.movementStatuses.values()].every(
      (status) => status === 'Delivered' || status === 'Removed'
    );
    if (allDelivered) state.status = 'AllDelivered';
  }
}

export function projectTripExecution(
  trip: MobileTripWorkTrip,
  intents: readonly TripExecutionIntent[]
): ProjectedTripExecution {
  const state = {
    status: trip.status,
    driverAcknowledged: Boolean(trip.driverAcknowledgedAt),
    stopStatuses: new Map(trip.stops.map((stop) => [stop.id, stop.status])),
    movementStatuses: new Map(
      trip.movements.map((movement) => [movement.id, movement.status])
    ),
  };
  let version = trip.version;
  const relevant = intents
    .filter((intent) => intent.tripId === trip.id && isLiveTripIntent(intent))
    .sort(
      (a, b) =>
        a.expectedVersion - b.expectedVersion ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id)
    );
  for (const intent of relevant) {
    if (!countsBeyondSnapshot(intent, trip.version)) continue;
    if (intent.expectedVersion < version) continue;
    if (intent.expectedVersion > version) break;
    applyIntent(state, intent);
    version = intent.receipt?.version ?? version + 1;
  }
  const active = relevant.filter(
    (intent) => intent.status !== 'done' && VISIBLE_ACTIVE.has(intent.status)
  );
  return {
    ...state,
    version,
    pendingCount: active.length,
    attention:
      active.find(
        (intent) =>
          intent.status === 'needs_attention' || intent.status === 'blocked'
      ) ?? null,
  };
}

/**
 * Applies only the contiguous, durable local command prefix to a work snapshot.
 * Screens use this projection immediately after the SQLite write, so an offline
 * action cannot leave a button enabled for the state the driver just left.
 * The server snapshot remains the authority and naturally replaces the prefix
 * after a successful replay/refetch.
 */
export function effectiveTripWork(
  trip: MobileTripWorkTrip,
  intents: readonly TripExecutionIntent[]
): MobileTripWorkTrip {
  const projected = projectTripExecution(trip, intents);
  const acknowledgement = intents.find(
    (intent) =>
      intent.tripId === trip.id &&
      intent.command === 'acknowledge' &&
      intent.expectedVersion < projected.version
  );
  return {
    ...trip,
    status: projected.status,
    version: projected.version,
    driverAcknowledgedAt: projected.driverAcknowledged
      ? trip.driverAcknowledgedAt ?? acknowledgement?.clientTimestamp ?? trip.releasedAt
      : null,
    stops: trip.stops.map((stop) => ({
      ...stop,
      status: projected.stopStatuses.get(stop.id) ?? stop.status,
    })),
    movements: trip.movements.map((movement) => ({
      ...movement,
      status: projected.movementStatuses.get(movement.id) ?? movement.status,
    })),
  };
}

function isDue(intent: TripExecutionIntent, now: Date): boolean {
  return !intent.nextAttemptAt || new Date(intent.nextAttemptAt) <= now;
}

function gateSatisfied(
  intent: TripExecutionIntent,
  gates: TripExecutionGates
): boolean {
  if (!intent.movementId) return true;
  const phase = intent.command === 'pickup_movement' ? 'Pickup' : 'Delivery';
  if (
    gates.pendingInspectionMovementKeys.has(
      mobileTripMovementKey(intent.tripId, intent.movementId, phase)
    )
  ) {
    return false;
  }
  return !(
    intent.command === 'deliver_movement' &&
    intent.loadId &&
    gates.pendingCodLoadIds.has(intent.loadId)
  );
}

export function nextEligibleTripIntent(
  intents: readonly TripExecutionIntent[],
  gates: TripExecutionGates,
  now: Date
): TripExecutionIntent | null {
  const active = intents
    .filter(
      (intent) =>
        isLiveTripIntent(intent) &&
        ELIGIBLE.has(intent.status) &&
        isDue(intent, now)
    )
    .sort(
      (a, b) =>
        a.expectedVersion - b.expectedVersion ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id)
    );
  return (
    active.find((intent) => {
      const predecessorsDone = intents.every(
        (other) =>
          other.tripId !== intent.tripId ||
          other.expectedVersion >= intent.expectedVersion ||
          !isLiveTripIntent(other) ||
          other.status === 'done'
      );
      return predecessorsDone && gateSatisfied(intent, gates);
    }) ?? null
  );
}

export function classifyTripExecutionFailure(
  cause: unknown,
  attempts: number,
  refusalAttempts: number,
  now: Date = new Date()
) {
  if (cause instanceof TripReceiptMismatchError) {
    return {
      status: 'blocked' as const,
      errorCode: 'invalid_trip_receipt',
      nextAttemptAt: null,
      stopRun: true,
      reason: 'invalid_trip_receipt',
      detail: null,
    };
  }
  const base = classifySyncFailure(cause, attempts, now, refusalAttempts);
  if (cause instanceof ApiRequestError && cause.status === 409 && isTripUpgradeRefusal(cause.body)) {
    // A retry cannot add capability to the immutable old request. Keep this
    // refusal terminal until the driver reviews fresh work and mints a new one.
    return { ...base, status: 'blocked' as const, reason: 'update_required', nextAttemptAt: null, stopRun: false };
  }
  if (
    cause instanceof ApiRequestError &&
    cause.status === 409 &&
    cause.reason === 'trip_custody_blocked' &&
    base.status === 'blocked' &&
    refusalAttempts < NEEDS_ATTENTION_REFUSAL_CEILING
  ) {
    return {
      ...base,
      status: 'needs_attention' as const,
      nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)).toISOString(),
      stopRun: false,
    };
  }
  return base;
}

export function receiptMatchesIntent(
  receipt: MobileTripExecutionReceipt,
  intent: TripExecutionIntent
): boolean {
  const target = intent.stopId ?? intent.movementId ?? null;
  return (
    receipt.tripId === intent.tripId &&
    receipt.version === intent.expectedVersion + 1 &&
    (receipt.subjectId ?? null) === target &&
    mobileTripExecutionOutcomeMatches(intent.command, receipt)
  );
}
