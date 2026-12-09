import type {
  MobileTripWorkStop,
  MobileTripWorkTrip,
} from '@billingclerk/shared/mobile/trip-work-contract';
import type { MobileTripExecutionCommand } from '@billingclerk/shared/mobile/trip-execution-contract';
import { collectionReportMatchesStage } from '@billingclerk/shared/collection-method';
import { tripStopProgress, tripStopWork, type TripStopTask } from './trip-work';

export type TripOverviewAction =
  | {
      kind: 'command';
      command: MobileTripExecutionCommand;
      label: string;
      stopId: string | null;
      captureLocation: boolean;
    }
  | { kind: 'open_stop'; label: string; stopId: string }
  | { kind: 'disabled'; label: string; reason: string };

export function tripOverviewAction(trip: MobileTripWorkTrip): TripOverviewAction {
  if (trip.status === 'Ready') {
    return {
      kind: 'disabled',
      label: 'Waiting for dispatch release',
      reason: 'Dispatch must release this Trip before road work starts.',
    };
  }
  if (trip.status === 'AllDelivered') {
    return {
      kind: 'disabled',
      label: 'Freight delivered',
      reason: 'The office now reviews and closes this Trip.',
    };
  }
  if (trip.status === 'Released' && !trip.driverAcknowledgedAt) {
    return {
      kind: 'command',
      command: 'acknowledge',
      label: 'Acknowledge Trip',
      stopId: null,
      captureLocation: false,
    };
  }
  if (trip.status === 'Released') {
    return {
      kind: 'command',
      command: 'start',
      label: 'Start Trip',
      stopId: null,
      captureLocation: true,
    };
  }
  const { current, next } = tripStopProgress(trip);
  if (current) {
    return { kind: 'open_stop', label: `Work at ${current.name}`, stopId: current.id };
  }
  if (next) {
    return {
      kind: 'command',
      command: 'arrive_stop',
      label: `Arrive at ${next.name}`,
      stopId: next.id,
      captureLocation: true,
    };
  }
  return {
    kind: 'disabled',
    label: 'Review route with dispatch',
    reason: 'No executable stop remains in the current Trip snapshot.',
  };
}

export type TripMovementAction =
  | { kind: 'inspection'; label: string }
  | { kind: 'cod'; label: string }
  | { kind: 'command'; command: 'pickup_movement' | 'deliver_movement'; label: string }
  | { kind: 'complete'; label: string }
  | { kind: 'disabled'; label: string; reason: string };

export function tripMovementAction(
  task: TripStopTask,
  options: {
    stopReached: boolean;
    driverId?: string | null;
    codEligible: boolean;
    codQueued: boolean;
  }
): TripMovementAction {
  if (!task.load) {
    return {
      kind: 'disabled',
      label: `${task.phase} unavailable`,
      reason: 'This movement no longer has an active load in the Trip. Ask dispatch to refresh the plan.',
    };
  }
  if (task.phase === 'Pickup' && ['PickedUp', 'OnDeck', 'Delivered'].includes(task.movement.status)) {
    return { kind: 'complete', label: 'Pickup recorded' };
  }
  if (task.phase === 'Delivery' && task.movement.status === 'Delivered') {
    return { kind: 'complete', label: 'Delivery recorded' };
  }
  if (!task.load || !task.load.assignmentMatchesTripDriver) {
    return {
      kind: 'disabled',
      label: `${task.phase} needs dispatch`,
      reason: 'The load assignment no longer matches this Trip driver.',
    };
  }
  const expected =
    task.phase === 'Pickup'
      ? task.movement.status === 'Planned'
      : task.movement.status === 'PickedUp';
  if (!expected) {
    return {
      kind: 'disabled',
      label: `${task.phase} needs dispatch`,
      reason: `This movement is ${task.movement.status}; dispatch must resolve it before ${task.phase.toLowerCase()}.`,
    };
  }
  if (!options.stopReached) {
    return {
      kind: 'disabled',
      label: `Arrive before ${task.phase.toLowerCase()}`,
      reason: 'Record arrival at this stop first.',
    };
  }
  const report = task.load.cod.collection;
  if (task.load.cod.required && options.codEligible && report && task.phase === (task.load.cod.collectionStage ?? 'Delivery') &&
      (!options.driverId || report.driverId !== options.driverId ||
       !collectionReportMatchesStage(task.load.cod.paymentMethod ?? 'COD', report, task.phase) ||
       report.tripScope?.tripId !== task.tripId || report.tripScope.movementId !== task.movement.id ||
       report.tripScope.stopId !== (task.phase === 'Pickup' ? task.movement.pickupStopId : task.movement.deliveryStopId))) {
    return { kind: 'disabled', label: 'Collection needs dispatch',
      reason: 'A collection report belongs to another driver or stop. Ask dispatch to reconcile it before collecting again.' };
  }
  if (!task.load.cargoInspectionPolicy && !task.evidence.signed) {
    return { kind: 'inspection', label: `${task.phase} inspection` };
  }
  if (
    task.phase === (task.load.cod.collectionStage ?? 'Delivery') &&
    task.load.cod.required &&
    options.codEligible &&
    !(
      collectionReportMatchesStage(task.load.cod.paymentMethod ?? "COD", task.load.cod.collection, task.phase) &&
      task.load.cod.collection?.tripScope?.tripId === task.tripId &&
      task.load.cod.collection.tripScope.stopId === (task.phase === "Pickup" ? task.movement.pickupStopId : task.movement.deliveryStopId) &&
      task.load.cod.collection.tripScope.movementId === task.movement.id
    )
  ) {
    if (task.load.cod.amountDueCents === null) {
      return {
        kind: 'disabled',
        label: 'Collection amount needs dispatch',
        reason: 'Dispatch must confirm the amount due at this stop.',
      };
    }
    if (options.codQueued) {
      return task.phase === 'Pickup'
        ? { kind: 'command', command: 'pickup_movement', label: 'Picked up' }
        : { kind: 'command', command: 'deliver_movement', label: 'Delivered' };
    }
    return { kind: 'cod', label: `Report ${task.load.cod.paymentMethod ?? 'COD'} collection` };
  }
  return task.phase === 'Pickup'
    ? { kind: 'command', command: 'pickup_movement', label: 'Record pickup' }
    : { kind: 'command', command: 'deliver_movement', label: 'Record delivery' };
}

export function canDepartTripStop(
  trip: MobileTripWorkTrip,
  stop: MobileTripWorkStop
): { allowed: boolean; reason: string | null } {
  if (!['Arrived', 'Working'].includes(stop.status)) {
    return { allowed: false, reason: 'Record arrival before departing this stop.' };
  }
  if (trip.status !== 'InProgress') {
    return { allowed: false, reason: 'This Trip is no longer accepting stop actions.' };
  }
  const work = tripStopWork(trip, stop.id);
  const incompleteDelivery = work.deliveries.some(
    (task) => task.movement.status !== 'Delivered'
  );
  const incompletePickup = work.pickups.some((task) =>
    ['Planned', 'ReadyForPickup', 'DeliveryException'].includes(task.movement.status)
  );
  return incompleteDelivery || incompletePickup
    ? { allowed: false, reason: 'Finish every delivery and pickup at this stop first.' }
    : { allowed: true, reason: null };
}
