/**
 * Reading a stored session's capture progress, in one place.
 *
 * The inspection screen has always derived this on hydrate; the Stop Workspace
 * needs the same answer to open the camera at the angle the driver actually
 * still owes. Two copies of the derivation would drift the moment the required
 * set changes, and the drift would be silent — both copies type-check and the
 * wrong one merely opens the camera at a photo already taken.
 */
import {
  captureReducer,
  initialCaptureState,
  nextAngle,
  type CaptureAction,
  type CaptureState,
} from '@billingclerk/core/capture-flow';
import {
  PHOTO_ANGLES,
  conditionsForbidCleanClaim,
  type PhotoAngle,
} from '@billingclerk/shared/inspection-shared';
import { liveConditionMarks } from './condition-repository';
import type { DurableInspectionSession } from './store-types';

/** What the durable session says about coverage, in the reducer's own shape. */
export function captureHydration(
  session: DurableInspectionSession
): Extract<CaptureAction, { type: 'hydrate' }> {
  const present = new Set(session.evidence.map((item) => item.angle));
  return {
    type: 'hydrate',
    covered: PHOTO_ANGLES.filter((angle) => present.has(angle)),
    extraCount: session.evidence.filter(
      (item) =>
        item.angle === null || !PHOTO_ANGLES.includes(item.angle as PhotoAngle)
    ).length,
    damageCount: liveConditionMarks(session).length,
    // Read straight off the durable session on EVERY hydrate. The inspection
    // screen re-hydrates on focus, so returning from the condition diagram
    // picks up an attestation the driver just made — and, just as importantly,
    // drops one the store cleared when they recorded a mark.
    attested: session.conditionNoDamageAt !== null,
    // The THIRD way of stating the condition (owner ruling, §18 item 10). Read
    // through the same predicate the attestation refusal and the server belt
    // use, so "a condition was recorded" cannot mean one thing to the gate that
    // opens Finish and another to the gate that forbids the clean claim.
    conditionsRecorded: conditionsForbidCleanClaim(session.conditions),
  };
}

/**
 * The reducer state a stored session implies, with no screen involved.
 *
 * The condition diagram needs the eight-angle answer to decide whether the
 * clean claim may be made, and it is a different screen from the one holding
 * the reducer. Deriving it here keeps ONE definition of "what this session has
 * captured" — two would drift, and the drift would be silent, because both
 * type-check and the wrong one merely offers a control it should not.
 */
export function captureStateForSession(
  session: DurableInspectionSession
): CaptureState {
  return captureReducer(initialCaptureState(), captureHydration(session));
}

/**
 * The angle to open the camera at.
 *
 * Falls back to the TOP of the sequence — `PHOTO_ANGLES[0]`, the odometer —
 * once the required set is covered, rather than refusing to open: a driver
 * returning to a finished car to re-shoot something must not meet a dead
 * control. The fallback used to be a hardcoded `'front'`, which is the third
 * slot: a driver re-entering a fully covered car landed mid-rail with no
 * indication of why, and the owner's stated flow is "start at the top and
 * auto-advance". Reading position 0 off the shared list also means the day the
 * sequence is reordered, this follows it instead of silently pointing at
 * whatever `front` has become.
 */
export function suggestedAngleForSession(
  session: DurableInspectionSession
): PhotoAngle {
  return nextAngle(captureStateForSession(session)) ?? PHOTO_ANGLES[0];
}

/**
 * How many of the eight REQUIRED angles each vehicle has on this device.
 *
 * The Stop Workspace needs this for two things at once, which is why it is one
 * derivation and not two: the row's coverage line ("5 of 8 photos"), so evidence
 * this phone is holding is visible without opening anything, and the routing
 * decision in `stopVehicleEntry` — a car whose eight angles are already captured
 * opens REVIEW, not the camera.
 *
 * Pure over the sessions it is handed (`sessionsForStop` has already scoped them
 * to this load and phase), so it is assertable in node with no store involved.
 * The keying rule is `conditionMarkCountsByVehicle`'s, unchanged: a session
 * whose vehicle has left the manifest contributes nothing, and the legacy
 * single-VIN shape — one session with a null vehicleId — is reported under the
 * LOAD's own id, the same fallback `locallyAccountedVehicleIds` uses.
 *
 * Close-ups and any other unlabeled photo count for NOTHING here: coverage is a
 * claim about the required checklist, and `captureHydration` puts extras in
 * `extraCount` for exactly that reason.
 */
export function photoCoverageByVehicle(
  sessions: readonly DurableInspectionSession[],
  loadId: string,
  vehicleIds: readonly string[]
): Map<string, number> {
  const scope = new Set(vehicleIds);
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const key =
      session.vehicleId === null
        ? scope.size === 0
          ? loadId
          : null
        : scope.has(session.vehicleId)
          ? session.vehicleId
          : null;
    if (key === null) continue;
    counts.set(key, captureHydration(session).covered.length);
  }
  return counts;
}
