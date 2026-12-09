import { isActiveDriverWork } from '@billingclerk/shared/mobile/active-work';
import type {
  MobileDirectWorkLoad,
  MobileTripWorkInspection,
  MobileTripWorkLoad,
  MobileTripWorkMovement,
  MobileTripWorkStop,
  MobileTripWorkTrip,
} from '@billingclerk/shared/mobile/trip-work-contract';

const TRIP_PRIORITY: Record<MobileTripWorkTrip['status'], number> = {
  InProgress: 0,
  Released: 1,
  Ready: 2,
  AllDelivered: 3,
};
const TERMINAL_STOP_STATUSES = new Set(['Departed', 'Skipped', 'Cancelled']);
const ONBOARD_MOVEMENT_STATUSES = new Set([
  'PickedUp',
  'OnDeck',
  'DeliveryException',
]);

export const TRIP_READ_ONLY_REASON =
  'Trip actions are view-only in this build. Contact dispatch to update the route.';

export interface TripNextAction {
  label: string;
  reason: string;
  stopId: string | null;
}

export interface TripStopEvidence {
  inspection: MobileTripWorkInspection | null;
  photoCount: number;
  signed: boolean;
  conditionRecorded: boolean;
}

export interface TripStopTask {
  tripId: string;
  phase: 'Delivery' | 'Pickup';
  movement: MobileTripWorkMovement;
  load: MobileTripWorkLoad | null;
  evidence: TripStopEvidence;
  exceptionMessages: string[];
}

export interface DirectWorkSummary {
  activeCount: number;
  confirmedPayCents: number | null;
  codDueCents: number | null;
}

function exactSum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Work money must remain non-negative integer cents.');
    }
    total += value;
    if (!Number.isSafeInteger(total)) {
      throw new Error('Work money total must remain integer cents.');
    }
  }
  return total;
}

export function directWorkSummary(
  loads: readonly MobileDirectWorkLoad[]
): DirectWorkSummary {
  // The SAME predicate the queue and the server use. This filter used to read
  // only the workflow state, so the pay and COD figures counted loads the office
  // had already closed (D-2026-0908-33).
  const active = loads.filter((load) =>
    isActiveDriverWork({ status: load.status, workflowState: load.workflow.state })
  );
  const pays = active.map((load) => load.driverPayCents);
  const codAmounts = active
    .filter((load) => load.cod.required)
    .map((load) => load.cod.amountDueCents);
  return {
    activeCount: active.length,
    confirmedPayCents: pays.every((value): value is number => value !== null)
      ? exactSum(pays)
      : null,
    codDueCents: codAmounts.every((value): value is number => value !== null)
      ? exactSum(codAmounts)
      : null,
  };
}

function timeValue(value: string | null): number {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

/** All server-returned Trips remain visible; priority only chooses the lead card. */
export function currentTrips(
  trips: readonly MobileTripWorkTrip[]
): MobileTripWorkTrip[] {
  return [...trips].sort(
    (a, b) =>
      TRIP_PRIORITY[a.status] - TRIP_PRIORITY[b.status] ||
      timeValue(a.plannedStartAt) - timeValue(b.plannedStartAt) ||
      a.tripNumber.localeCompare(b.tripNumber) ||
      a.id.localeCompare(b.id)
  );
}

export function orderedTripStops(trip: MobileTripWorkTrip): MobileTripWorkStop[] {
  return [...trip.stops].sort(
    (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id)
  );
}

export function tripStopProgress(trip: MobileTripWorkTrip): {
  current: MobileTripWorkStop | null;
  next: MobileTripWorkStop | null;
} {
  const stops = orderedTripStops(trip);
  const current =
    stops.find((stop) => stop.status === 'Working') ??
    stops.find((stop) => stop.status === 'Arrived') ??
    null;
  const currentIndex = current ? stops.findIndex((stop) => stop.id === current.id) : -1;
  const remaining = stops.filter(
    (stop, index) =>
      index > currentIndex && !TERMINAL_STOP_STATUSES.has(stop.status)
  );
  const next =
    remaining.find((stop) => stop.status === 'EnRoute') ??
    remaining.find((stop) => stop.status === 'Planned') ??
    remaining[0] ??
    null;
  return { current, next };
}

export function movementVehicleLabel(movement: MobileTripWorkMovement): string {
  return (
    movement.vehicle.vehicleInfo ??
    movement.vehicle.vehicleType ??
    (movement.vehicle.vinLast6 ? `VIN ending ${movement.vehicle.vinLast6}` : null) ??
    'Vehicle'
  );
}

function actionCandidate(
  tasks: readonly TripStopTask[],
  statuses: ReadonlySet<string>
): TripStopTask | null {
  return tasks.find((task) => statuses.has(task.movement.status)) ?? null;
}

export function tripNextAction(trip: MobileTripWorkTrip): TripNextAction {
  if (trip.status === 'Ready') {
    return {
      label: 'Waiting for dispatch release',
      reason: TRIP_READ_ONLY_REASON,
      stopId: null,
    };
  }
  if (trip.status === 'Released') {
    return {
      label: trip.driverAcknowledgedAt ? 'Start Trip' : 'Acknowledge Trip',
      reason: TRIP_READ_ONLY_REASON,
      stopId: null,
    };
  }
  if (trip.status === 'AllDelivered') {
    return {
      label: 'Waiting for dispatch closeout',
      reason: TRIP_READ_ONLY_REASON,
      stopId: null,
    };
  }

  const { current, next } = tripStopProgress(trip);
  if (!current) {
    return {
      label: next ? `Arrive at ${next.name}` : 'Review route with dispatch',
      reason: TRIP_READ_ONLY_REASON,
      stopId: next?.id ?? null,
    };
  }

  const work = tripStopWork(trip, current.id);
  const deliveryException = actionCandidate(
    work.deliveries,
    new Set(['DeliveryException'])
  );
  if (deliveryException) {
    return {
      label: `Resolve delivery exception · ${movementVehicleLabel(deliveryException.movement)}`,
      reason: TRIP_READ_ONLY_REASON,
      stopId: current.id,
    };
  }
  const assignmentConflict = [...work.deliveries, ...work.pickups].find(
    (task) => !task.load || !task.load.assignmentMatchesTripDriver
  );
  if (assignmentConflict) {
    return {
      label: `Load assignment needs dispatch · ${movementVehicleLabel(assignmentConflict.movement)}`,
      reason: TRIP_READ_ONLY_REASON,
      stopId: current.id,
    };
  }
  const delivery = actionCandidate(
    work.deliveries,
    new Set(['PickedUp', 'OnDeck'])
  );
  if (delivery) {
    return {
      label: `Deliver ${movementVehicleLabel(delivery.movement)}`,
      reason: TRIP_READ_ONLY_REASON,
      stopId: current.id,
    };
  }
  const reservedPickup = actionCandidate(
    work.pickups,
    new Set(['ReadyForPickup'])
  );
  if (reservedPickup) {
    return {
      label: `Pickup needs dispatch · ${movementVehicleLabel(reservedPickup.movement)}`,
      reason: TRIP_READ_ONLY_REASON,
      stopId: current.id,
    };
  }
  const pickup = actionCandidate(work.pickups, new Set(['Planned']));
  if (pickup) {
    return {
      label: `Pick up ${movementVehicleLabel(pickup.movement)}`,
      reason: TRIP_READ_ONLY_REASON,
      stopId: current.id,
    };
  }
  return {
    label: `Depart ${current.name}`,
    reason: TRIP_READ_ONLY_REASON,
    stopId: current.id,
  };
}

function evidenceFor(
  load: MobileTripWorkLoad | null,
  movement: MobileTripWorkMovement,
  phase: 'Delivery' | 'Pickup'
): TripStopEvidence {
  const inspection =
    load?.inspections.find((candidate) => candidate.vehicleId === movement.vehicleId) ??
    null;
  const photoCount =
    inspection?.photos.filter((photo) => photo.phase === phase).length ?? 0;
  return {
    inspection,
    photoCount,
    signed:
      phase === 'Pickup'
        ? inspection?.pickupSignedAt !== null && inspection?.pickupSignedAt !== undefined
        : inspection?.deliverySignedAt !== null &&
          inspection?.deliverySignedAt !== undefined,
    conditionRecorded:
      phase === 'Pickup'
        ? inspection?.pickupConditionNoDamageAt !== null &&
          inspection?.pickupConditionNoDamageAt !== undefined
        : inspection?.deliveryConditionNoDamageAt !== null &&
          inspection?.deliveryConditionNoDamageAt !== undefined,
  };
}

function taskFor(
  trip: MobileTripWorkTrip,
  movement: MobileTripWorkMovement,
  phase: 'Delivery' | 'Pickup'
): TripStopTask {
  const load = trip.loads.find((candidate) => candidate.id === movement.loadId) ?? null;
  const exceptionMessages = [
    movement.exceptionCode,
    movement.exceptionNote,
    movement.vehicle.needsReview ? 'Vehicle needs dispatch review' : null,
    load?.needsReview ? 'Load needs dispatch review' : null,
    load?.delayReason ? `Delay: ${load.delayReason}` : null,
  ].filter((value): value is string => Boolean(value));
  return {
    tripId: trip.id,
    phase,
    movement,
    load,
    evidence: evidenceFor(load, movement, phase),
    exceptionMessages,
  };
}

function taskOrder(
  phase: 'Delivery' | 'Pickup',
  a: TripStopTask,
  b: TripStopTask
): number {
  const sequence = phase === 'Delivery' ? 'unloadingSequence' : 'loadingSequence';
  return (
    (a.movement[sequence] ?? Number.MAX_SAFE_INTEGER) -
      (b.movement[sequence] ?? Number.MAX_SAFE_INTEGER) ||
    a.movement.vehicle.position - b.movement.vehicle.position ||
    a.movement.id.localeCompare(b.movement.id)
  );
}

/** The Stop workspace always presents unload work before pickup work. */
export function tripStopWork(
  trip: MobileTripWorkTrip,
  stopId: string
): { deliveries: TripStopTask[]; pickups: TripStopTask[] } {
  const active = trip.movements.filter((movement) => movement.status !== 'Removed');
  const deliveries = active
    .filter((movement) => movement.deliveryStopId === stopId)
    .map((movement) => taskFor(trip, movement, 'Delivery'))
    .sort((a, b) => taskOrder('Delivery', a, b));
  const pickups = active
    .filter((movement) => movement.pickupStopId === stopId)
    .map((movement) => taskFor(trip, movement, 'Pickup'))
    .sort((a, b) => taskOrder('Pickup', a, b));
  return { deliveries, pickups };
}

export function onboardMovements(
  trip: MobileTripWorkTrip
): MobileTripWorkMovement[] {
  return trip.movements.filter((movement) =>
    ONBOARD_MOVEMENT_STATUSES.has(movement.status)
  );
}

export function tripCapacity(trip: MobileTripWorkTrip): {
  usedUnits: number;
  nominalUnits: number | null;
} {
  return {
    usedUnits: onboardMovements(trip).reduce(
      (total, movement) => total + movement.capacityUnits,
      0
    ),
    nominalUnits: trip.trailer?.nominalVehicleCapacity ?? null,
  };
}
