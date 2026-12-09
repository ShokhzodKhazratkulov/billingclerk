/**
 * The stop — one load's pickup or delivery leg, as the driver experiences it.
 *
 * ZERO SERVER IMPORTS (C-8). This module is read by the tab layout's children
 * and by the closeout, so a transitive pull on `db`/`with-org`/`pg` here breaks
 * `npm run build` while tsc and vitest stay green.
 *
 * A "stop" in this file is deliberately NOT the `TripStop` the trip work will
 * introduce. It is one load, one leg, derived entirely from data the loads
 * payload already carries. No stop, appointment window, facility or ETA column
 * exists on the server today, so anything this module cannot derive it does not
 * draw — drawing an ETA nobody computed is a fabricated signal (C-31).
 */
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';

import { formatDateUTC } from './format';
import type { InspectionPhase, MobileLoad, MobileVehicle } from './types';
import { isVehicleSigned, isVehicleWaived } from './vehicle-progress';

/** Which leg of the load the driver is standing in. */
export function stopPhaseForLoad(load: MobileLoad): InspectionPhase {
  switch (load.workflow.state) {
    case 'InTransit':
    case 'DeliveryArrived':
    case 'DeliveryInspected':
    case 'Completed':
      return 'Delivery';
    default:
      return 'Pickup';
  }
}

export interface StopNavigate {
  kind: 'coords' | 'address' | 'none';
  value: string | null;
}

export interface StopContact {
  kind: 'tel' | 'text' | 'none';
  /** A dialable number for `tel:`, otherwise the raw instruction text. */
  value: string | null;
  display: string | null;
}

export interface StopIdentity {
  placeLine: string;
  addressLine: string | null;
  direction: InspectionPhase;
  vehicleCount: number;
  dayLabel: string;
  instructions: string | null;
  navigate: StopNavigate;
  contact: StopContact;
}

/**
 * A phone number is only offered when one can actually be dialled.
 *
 * The contact columns are free text — "Yard office (845) 555-0134 ask for Rita"
 * is a real value. Rendering a Call button over "Ask at the gate" promises a
 * capability the device does not have, so the text is shown as text instead.
 */
const PHONE_PATTERN = /(\+?\d[\d\s().-]{8,}\d)/;

function extractContact(raw: string | null): StopContact {
  const text = raw?.trim() ?? '';
  if (!text) return { kind: 'none', value: null, display: null };
  const match = PHONE_PATTERN.exec(text);
  if (!match) return { kind: 'text', value: text, display: text };
  const digits = match[1].replace(/[^\d+]/g, '');
  // Ten or eleven digits is a North American number; anything shorter is a
  // door code or a lot number that happened to look like one.
  if (digits.replace(/\D/g, '').length < 10) {
    return { kind: 'text', value: text, display: text };
  }
  return { kind: 'tel', value: digits, display: text };
}

export function stopIdentity(
  load: MobileLoad,
  phase: InspectionPhase
): StopIdentity {
  const isPickup = phase === 'Pickup';
  const placeLine = isPickup ? load.origin : load.destination;
  const addressLine = isPickup ? load.originAddress : load.destinationAddress;
  const lat = isPickup ? load.originLat : load.destLat;
  const lng = isPickup ? load.originLng : load.destLng;
  const instructions = isPickup ? load.pickupNotes : load.deliveryNotes;

  const navigate: StopNavigate =
    lat !== null && lng !== null
      ? { kind: 'coords', value: `${lat},${lng}` }
      : addressLine
        ? { kind: 'address', value: addressLine }
        : { kind: 'none', value: null };

  return {
    placeLine,
    addressLine,
    direction: phase,
    // A load with no per-vehicle rows is a one-car load whose manifest predates
    // the vehicles table; it still has exactly one car to work.
    vehicleCount: Math.max(1, load.vehicles.length),
    // Day-grain columns are written at UTC midnight, so a local-timezone
    // formatter shows every US driver the previous day.
    dayLabel: formatDateUTC(
      isPickup ? load.pickupDate : (load.promisedDeliveryDate ?? load.deliveryDate)
    ),
    instructions: instructions?.trim() ? instructions : null,
    navigate,
    contact: extractContact(isPickup ? load.originContact : load.destinationContact),
  };
}

export type StopAction =
  | { kind: 'acknowledge'; command: DriverWorkflowCommand }
  | { kind: 'arrive'; command: DriverWorkflowCommand }
  | { kind: 'work' }
  /** The second half of a closed-out stop — see below. */
  | { kind: 'recover'; command: DriverWorkflowCommand }
  | { kind: 'none' };

/**
 * The single thing this stop is asking the driver to do next.
 *
 * `recover` is a FALLBACK AFFORDANCE, not a legacy one, and the comment here
 * used to say the opposite. It claimed the collapse had stopped minting
 * `PickupInspected` and `DeliveryInspected` and that only an older install could
 * be stranded in them. Owner decision #369 retired the composite commands and
 * kept the two-step machine, so both states are minted by every build: a signed
 * pickup lands in `PickupInspected` owing `start-transit`, a signed delivery in
 * `DeliveryInspected` owing `complete`.
 *
 * What changed is who taps it. The sync layer now enqueues that second command
 * the moment the stop's confirmation lands (`chainedWorkflowCommand`), so the
 * driver ordinarily never sees this state at all — §18 item 16. It stays drawn
 * because a chain that could not run (the app was killed before the confirm
 * settled, a pre-upgrade install, a load advanced from another device) must
 * still leave the driver a way out rather than a stranded load.
 */
export function stopActionForLoad(load: MobileLoad): StopAction {
  return stopActionForState(load.workflow.state, load.cargoInspectionPolicy ? "external" : "native");
}

/**
 * The same answer, from a state rather than a load.
 *
 * Split out so the merged view can ask it about an EFFECTIVE state — the one
 * this load is in once the intents this phone is still holding are counted —
 * without fabricating a `MobileLoad` to ask it with. `stopActionForLoad` is left
 * as the server-state entry point every existing caller already uses, so the two
 * cannot drift into different answers for the same state.
 */
export function stopActionForState(
  state: MobileLoad['workflow']['state'],
  mode: 'native' | 'external' = 'native'
): StopAction {
  if (mode === 'external' && state === 'Assigned') return { kind: 'arrive', command: 'arrive-pickup' };
  switch (state) {
    case 'Assigned':
      return { kind: 'acknowledge', command: 'acknowledge' };
    case 'Acknowledged':
      return { kind: 'arrive', command: 'arrive-pickup' };
    case 'InTransit':
      return { kind: 'arrive', command: 'arrive-delivery' };
    case 'PickupArrived':
    case 'VinVerified':
    case 'DeliveryArrived':
      return { kind: 'work' };
    case 'PickupInspected':
      return { kind: 'recover', command: 'start-transit' };
    case 'DeliveryInspected':
      return { kind: 'recover', command: 'complete' };
    default:
      return { kind: 'none' };
  }
}

/**
 * What the closeout button says.
 *
 * Plain driver copy, owned here. It used to read `COMPOSITE_ACTION_LABELS`,
 * which tied the words on a button to a command the server could not execute —
 * so the label survived the composite's retirement while the command did not,
 * and this is where it belongs anyway. What the driver is told they are doing
 * ("Complete pickup") and which command carries it (`stopConfirmCommand`) are
 * different questions, and coupling them is what made a wire concern into a
 * copy dependency.
 *
 * `stopCloseoutCommand` and `stopCloseoutExpectedState` were beside this and are
 * gone with the composite; nothing outside those two ever called them.
 */
const STOP_CLOSEOUT_LABELS: Record<InspectionPhase, string> = {
  Pickup: 'Complete pickup',
  Delivery: 'Complete delivery',
};

export function stopCloseoutLabel(phase: InspectionPhase): string {
  return STOP_CLOSEOUT_LABELS[phase];
}

export interface StopAccountability {
  /** Vehicles the SERVER has confirmed signed for this phase. */
  confirmed: number;
  /** Vehicles this DEVICE has signed and queued but the server has not confirmed. */
  locallyAccounted: number;
  /** Vehicles the office released, which the gate no longer waits on. */
  waived: number;
  total: number;
  /** Vehicles that are neither confirmed, locally accounted, nor released. */
  awaiting: MobileVehicle[];
}

/**
 * Who is accounted for at this stop, and by whose word.
 *
 * `confirmed` and `locallyAccounted` are reported SEPARATELY and never summed.
 * They are different facts: one is the server's, one is this phone's, and the
 * closeout says so in different words. Folding them into a single number would
 * let the app claim server confirmation it does not have.
 *
 * The local set is INJECTED rather than read here, which is what keeps this
 * module pure and free of the durable store. The caller supplies it from
 * `locallyAccountedVehicleIds`, whose source is `finishQueuedAt` — set only by
 * `queueInspectionFinish`, after the signature is staged and the sign command
 * minted. Not `signedAt`, which is stamped only once the sign command reaches
 * `done` — i.e. after a successful POST — and so is null in exactly the offline
 * case this exists for. And not "a session exists", which is true after the
 * first photo.
 */
export function stopAccountability(
  load: MobileLoad,
  phase: InspectionPhase,
  locallyAccountedVehicleIds: ReadonlySet<string>
): StopAccountability {
  const vehicles = load.vehicles;
  // A load whose manifest predates per-vehicle rows still has one car to
  // account for, and its inspection carries a null vehicleId. `isVehicleSigned`
  // cannot answer here — its legacy fallback requires exactly one entry in
  // `vehicles`, and this is the case where there are none — so the rows are
  // read directly rather than through a helper that would silently return false.
  if (vehicles.length === 0) {
    const rows = load.inspections ?? (load.inspection ? [load.inspection] : []);
    const confirmed = rows.some((row) =>
      phase === 'Pickup' ? row.pickupSignedAt !== null : row.deliverySignedAt !== null
    )
      ? 1
      : 0;
    return {
      confirmed,
      locallyAccounted: confirmed === 0 && locallyAccountedVehicleIds.size > 0 ? 1 : 0,
      waived: 0,
      total: 1,
      awaiting: [],
    };
  }

  let confirmed = 0;
  let locallyAccounted = 0;
  let waived = 0;
  const awaiting: MobileVehicle[] = [];

  for (const vehicle of vehicles) {
    if (isVehicleSigned(load, vehicle.id, phase)) {
      confirmed += 1;
      continue;
    }
    if (locallyAccountedVehicleIds.has(vehicle.id)) {
      locallyAccounted += 1;
      continue;
    }
    if (isVehicleWaived(vehicle)) {
      waived += 1;
      continue;
    }
    awaiting.push(vehicle);
  }

  return { confirmed, locallyAccounted, waived, total: vehicles.length, awaiting };
}

/** Whether the driver may close this stop at all. */
export function stopCloseoutReady(accountability: StopAccountability): boolean {
  return accountability.awaiting.length === 0;
}
