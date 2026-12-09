/**
 * Driver-facing words for a server refusal.
 *
 * The ONLY import is the shared workflow contract, which is constants, types
 * and pure functions with zero server imports of its own (C-8): this module is
 * read by components, and anything that transitively reaches the store or the
 * network cannot be.
 *
 * The server's prose `error` string is written for whoever is reading a log. It
 * says "Complete the vehicle inspection before continuing" on a load where the
 * driver already completed THEIR inspection and is waiting on a second vehicle.
 * These sentences answer the only question the driver actually has, which is
 * whether they are the one who has to do something.
 */
import {
  DRIVER_WORKFLOW_STATES,
  workflowStateOrdinal,
  type DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';

export type RefusalAudience = 'driver-acts' | 'waiting';

export interface RefusalCopy {
  /** One line, sentence case, no trailing period — it is a headline. */
  headline: string;
  /** Who has to move. `waiting` means the phone will clear it by itself. */
  audience: RefusalAudience;
}

const REFUSAL_COPY: Record<string, RefusalCopy> = {
  inspection_missing: {
    headline: 'A vehicle on this load still needs its inspection',
    audience: 'driver-acts',
  },
  inspection_unsigned: {
    headline: 'A vehicle on this load still needs its signature',
    audience: 'driver-acts',
  },
  insufficient_evidence: {
    // NOT "still uploading". By the time a confirm-workflow can receive this,
    // every upload command ahead of it has already reached `done` — the
    // uploadsDone barrier guarantees it — so nothing is in flight. The angle is
    // genuinely absent and only the driver can supply it.
    headline: 'A vehicle on this load is missing a required photo',
    audience: 'driver-acts',
  },
  all_vehicles_waived: {
    headline: 'Every vehicle here was waived — dispatch has to reassign this load',
    audience: 'waiting',
  },
  cod_unresolved: {
    headline: 'Report the cash-on-delivery outcome to finish this load',
    audience: 'driver-acts',
  },
  // Names the TRIP, because that is the only fact that helps: the load did not
  // fail and the driver did nothing wrong — dispatch moved it into a trip, and
  // the work now happens through that trip's stops. `driver-acts`, not
  // `waiting`: nothing on this phone clears it by itself, and the move the
  // driver has to make is to open the trip.
  trip_owned: {
    headline: 'This load is now part of a trip — open the trip to continue',
    audience: 'driver-acts',
  },
  // `invalid_state` is DELIBERATELY ABSENT from this table. Its one name
  // covers two opposite situations and only the payload's DIRECTION separates
  // them, so a lookup keyed on the reason alone cannot answer it — see
  // `INVALID_STATE_COPY` and `refusalCopyFor` below (C-44).
};

/**
 * `invalid_state`, which is TWO refusals wearing one name (C-44).
 *
 * The server (and the demo engine, which mirrors its shape) sends this reason
 * with `actualState` — where the load actually is — and `expectedState`, where
 * this command required it to be. Those two orderings are opposite answers:
 *
 * - AHEAD (`actualState` past `expectedState`): the step is already taken.
 *   Nobody on this phone can do anything, and the queue clears itself.
 * - BEHIND (`actualState` short of `expectedState`): an EARLIER command has
 *   not landed yet. This is the ordinary shape of a phone holding a chain of
 *   commands, and the driver is the one who can move it — by syncing.
 *
 * One sentence was written for both: "This load moved on another device —
 * refresh to see the next step", `audience: 'waiting'`. On the BEHIND half
 * that sentence is a FALSE CLAIM (there is no other device; the smoke run that
 * produced it used one install and one simulator) and its audience mutes the
 * only person who can act. Direction decides the words; the reason never does.
 */
const INVALID_STATE_COPY: Record<RefusalDirection, RefusalCopy> = {
  ahead: {
    headline: 'This load already moved past this step',
    audience: 'waiting',
  },
  behind: {
    headline: 'This step is waiting on an earlier one to finish sending',
    audience: 'driver-acts',
  },
  // Cancelled is off the chain, and a payload with no usable states is a
  // refusal we cannot place. Both take the BEHIND words on purpose: they are
  // the half that names no other device and leaves the driver a move.
  unplaceable: {
    headline: 'This step is waiting on an earlier one to finish sending',
    audience: 'driver-acts',
  },
};

/** Where the load actually is, relative to what the command required. */
export type RefusalDirection = 'ahead' | 'behind' | 'unplaceable';

/**
 * The two workflow states a refusal payload carries, read defensively.
 *
 * `detail` is stored verbatim from the wire and survives a relaunch, so it may
 * be anything at all — and an unrecognized state name is `null`, never a
 * guess. Mirrors `actualStateFromDetail` in `driver-outbox-contract.ts`; that
 * module cannot be imported here (it reaches the durable store's types) and
 * this one must stay importable by any component.
 */
export interface RefusalStates {
  actualState: DriverWorkflowState | null;
  expectedState: DriverWorkflowState | null;
}

function workflowState(value: unknown): DriverWorkflowState | null {
  return typeof value === 'string' &&
    (DRIVER_WORKFLOW_STATES as readonly string[]).includes(value)
    ? (value as DriverWorkflowState)
    : null;
}

export function refusalStatesFromDetail(detail: unknown): RefusalStates {
  if (typeof detail !== 'object' || detail === null) {
    return { actualState: null, expectedState: null };
  }
  const record = detail as Record<string, unknown>;
  return {
    actualState: workflowState(record.actualState),
    expectedState: workflowState(record.expectedState),
  };
}

/**
 * AHEAD, BEHIND, or not placeable at all.
 *
 * `workflowStateOrdinal` is the SHARED ordering (it answers -1 for
 * `Cancelled`), deliberately not a second private one: the driver outbox's
 * merged view and the inspection queue's refusal classifier already compare
 * states with it, and a second ordering is how two answers come to differ.
 *
 * Equal ordinals are `unplaceable`, not `ahead`: a command refused while the
 * load sits exactly where the command required it is a contradiction, and the
 * safe reading of a contradiction is the one that claims nothing about another
 * device.
 */
export function refusalDirection(states: RefusalStates): RefusalDirection {
  const { actualState, expectedState } = states;
  if (actualState === null || expectedState === null) return 'unplaceable';
  const actual = workflowStateOrdinal(actualState);
  const expected = workflowStateOrdinal(expectedState);
  if (actual < 0 || expected < 0) return 'unplaceable';
  if (actual > expected) return 'ahead';
  if (actual < expected) return 'behind';
  return 'unplaceable';
}

/**
 * Copy for a refusal reason, or null when the reason is unknown to this build.
 *
 * Null is a real answer, not a gap to paper over: a server that grows a new
 * reason must not make an older binary invent a sentence about it. The caller
 * falls back to the command's stored `error` string, which is the server's own
 * words and is always present.
 *
 * `detail` is REQUIRED rather than optional, and that is the guard: it is the
 * payload every call site already stores beside the reason, and demanding it
 * is what stops the next caller from resolving `invalid_state` with no evidence
 * of which direction the refusal came from (C-44). Callers that genuinely hold
 * no payload pass `null`, which reads as `unplaceable` — the half that claims
 * nothing about another device.
 */
export function refusalCopyFor(
  reason: string | null,
  detail: unknown
): RefusalCopy | null {
  if (reason === null) return null;
  if (reason === 'invalid_state') {
    return INVALID_STATE_COPY[refusalDirection(refusalStatesFromDetail(detail))];
  }
  return REFUSAL_COPY[reason] ?? null;
}

/**
 * What a refused VIN says to the person holding the phone.
 *
 * DELIBERATELY NOT in `REFUSAL_COPY`. That table feeds the load banner, which
 * is the surface a retired VIN refusal must never light up: nothing is stuck,
 * nothing is retrying, and the only move is on the sheet the driver just used.
 * These are sentences, not headlines, so they end with a full stop and name the
 * move.
 *
 * `vinLast6` is the LOAD's own, never the server's — the refusal body carries
 * no VIN and must not, or the expected value would arrive on the very screen
 * the driver types into. Six characters is how a yard names a car. Null when
 * the phone holds none, in which case the sentence omits it rather than
 * printing an empty bracket.
 *
 * `vin_missing` reads differently on purpose. The sheet refuses to submit a VIN
 * `normalizeVin` rejects, so this reason on the wire means the OFFICE has no
 * complete VIN for the vehicle, and telling the driver to read the VIN again
 * would send them back to a number that was never the problem.
 * `vehicle_selection_required` reads differently again: what the server refused
 * is the VEHICLE the command named, which dispatch removed from the load, so
 * the move is to pick the other car rather than to retype anything.
 */
export function vinRefusalSentence(
  reason: string,
  vinLast6: string | null
): string | null {
  const trimmed = vinLast6?.trim() ?? '';
  const last6 = trimmed.length > 0 ? trimmed.slice(-6) : null;
  if (reason === 'vin_mismatch') {
    // NOT "check the plate": in a yard that reads as the licence plate, which
    // is not what was typed and not where the answer is. Name the two places
    // the VIN is actually stamped.
    return last6
      ? `That VIN does not match the assigned vehicle (ending ${last6}). Read the VIN off the dash or door jamb and try again.`
      : 'That VIN does not match the assigned vehicle. Read the VIN off the dash or door jamb and try again.';
  }
  if (reason === 'vin_missing') {
    return 'The office has no complete VIN on file for this vehicle, so it cannot be checked here. Call dispatch.';
  }
  if (reason === 'vehicle_selection_required') {
    // The VIN was never the problem: dispatch withdrew the vehicle this
    // command named while the phone was offline, so the load no longer has a
    // car by that id. No last-six fragment, because naming a vehicle that is
    // not on the load any more is the confusion, not the cure.
    return 'The office no longer has that vehicle assigned to this load. Pick the other vehicle, or call dispatch.';
  }
  return null;
}

/**
 * The angles named in an `insufficient_evidence` refusal, or an empty array.
 *
 * Reads the `detail` payload the server already ships. Defensive by shape, not
 * by trust: `detail` is stored verbatim from the wire and survives a relaunch,
 * so it may be anything at all.
 */
export function missingAnglesFromDetail(detail: unknown): string[] {
  if (typeof detail !== 'object' || detail === null) return [];
  const value = (detail as Record<string, unknown>).missingAngles;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}
