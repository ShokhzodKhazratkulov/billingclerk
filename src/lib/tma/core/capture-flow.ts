/**
 * Guided inspection capture — the checklist state machine.
 *
 * Pure reducer over the EXISTING angle vocabulary in lib/inspection-shared.ts;
 * this file deliberately does not invent a second one. It decides what the
 * driver is asked for next and when a phase may be signed, so the same rules
 * drive React today and React Native later.
 *
 * Server contract: every required evidence slot must be present before
 * signature. The client mirrors the same contract so the final server
 * rejection is a race/integrity guard, not a surprise.
 */

import {
  PHOTO_ANGLES,
  PHOTO_ANGLE_LABELS,
  type PhotoAngle,
} from "../../inspection-shared";

/**
 * The driver journey has no damage STEP. Condition capture happens inside the
 * camera as a persistent secondary action, so a clean vehicle never sees a
 * condition surface at all and nothing prompts for damage that is not there.
 */
export type CaptureStep = "photos" | "review" | "sign";

export interface CaptureState {
  step: CaptureStep;
  /** Angles with at least one captured photo, in capture order. */
  covered: PhotoAngle[];
  /** Photos taken outside the checklist (extra detail shots). */
  extraCount: number;
  damageCount: number;
  /**
   * The driver AFFIRMATIVELY reported no damage for this phase.
   *
   * Not derivable from `damageCount === 0`: that is silence, and silence is the
   * state a driver who never looked at the car is also in. The two produced
   * byte-identical records until this field existed.
   */
  attested: boolean;
  /**
   * This phase recorded a visibility limitation — Dark / Rain / Snow / Dirty
   * vehicle.
   *
   * A THIRD way of stating the condition, and the owner's ruling on §18 item 10:
   * a ticked chip IS a statement about the vehicle. It says "I could not see all
   * of it", which is a fact worth having on the bill of lading and is exactly
   * what silence is not. So it satisfies `canFinish` on its own.
   *
   * It deliberately does NOT satisfy `attested`, and the two must never be
   * merged: `attested` is the affirmative CLEAN claim, and a vehicle nobody
   * could see cannot be certified undamaged. Requiring the attestation here
   * instead would have left the driver two options — retract an honest chip, or
   * invent a mark — which is how a truthful field gets trained out of a fleet.
   */
  conditionsRecorded: boolean;
  /** Set once the driver has seen the review summary. */
  reviewed: boolean;
}

export type CaptureAction =
  | {
      type: "hydrate";
      covered: readonly PhotoAngle[];
      extraCount: number;
      damageCount: number;
      attested: boolean;
      conditionsRecorded: boolean;
    }
  | { type: "photoCaptured"; angle: PhotoAngle | null }
  | { type: "photoRemoved"; angle: PhotoAngle | null }
  | { type: "damageChanged"; count: number }
  | { type: "goToStep"; step: CaptureStep }
  | { type: "advance" }
  | { type: "back" };

const STEP_ORDER: CaptureStep[] = ["photos", "review", "sign"];

export function initialCaptureState(): CaptureState {
  return {
    step: "photos",
    covered: [],
    extraCount: 0,
    damageCount: 0,
    attested: false,
    conditionsRecorded: false,
    reviewed: false,
  };
}

export function captureReducer(state: CaptureState, action: CaptureAction): CaptureState {
  switch (action.type) {
    case "hydrate": {
      const covered = new Set(action.covered);
      return {
        ...state,
        covered: PHOTO_ANGLES.filter((angle) => covered.has(angle)),
        extraCount: Math.max(0, action.extraCount),
        damageCount: Math.max(0, action.damageCount),
        // Taken from the durable session on every hydrate, never merged with
        // what is already in state. The store is the authority: adding a mark
        // CLEARS the attestation there, and a screen that kept its own `true`
        // would go on offering Finish over a claim the device has retracted.
        attested: action.attested,
        // Same authority, same reason: the chips live on the durable session
        // and a screen that kept its own copy would go on offering Finish over
        // a chip the driver has since cleared.
        conditionsRecorded: action.conditionsRecorded,
      };
    }

    case "photoCaptured": {
      if (action.angle === null) {
        return { ...state, extraCount: state.extraCount + 1 };
      }
      // Idempotent per angle: a retake replaces rather than double-counting.
      if (state.covered.includes(action.angle)) return state;
      return { ...state, covered: [...state.covered, action.angle] };
    }

    case "photoRemoved": {
      if (action.angle === null) {
        return { ...state, extraCount: Math.max(0, state.extraCount - 1) };
      }
      return { ...state, covered: state.covered.filter((angle) => angle !== action.angle) };
    }

    case "damageChanged":
      return { ...state, damageCount: Math.max(0, action.count) };

    case "goToStep":
      // Reaching review is what marks it seen — the driver cannot be said to
      // have reviewed a summary they never opened.
      return {
        ...state,
        step: action.step,
        reviewed: state.reviewed || action.step === "review",
      };

    case "advance": {
      const index = STEP_ORDER.indexOf(state.step);
      const next = STEP_ORDER[Math.min(index + 1, STEP_ORDER.length - 1)];
      return { ...state, step: next, reviewed: state.reviewed || next === "review" };
    }

    case "back": {
      const index = STEP_ORDER.indexOf(state.step);
      return { ...state, step: STEP_ORDER[Math.max(index - 1, 0)] };
    }

    default:
      return state;
  }
}

// ── Selectors ────────────────────────────────────────────────────────────────

/**
 * The next required photo to ask for in driver capture order.
 *
 * The evidence slots follow the same order as the field camera rail.
 */
export function nextAngle(state: CaptureState): PhotoAngle | null {
  return PHOTO_ANGLES.find((angle) => !state.covered.includes(angle)) ?? null;
}

export function remainingAngles(state: CaptureState): PhotoAngle[] {
  return PHOTO_ANGLES.filter((angle) => !state.covered.includes(angle));
}

export interface CaptureProgress {
  done: number;
  total: number;
  /** 0–1, for a progress indicator. */
  ratio: number;
  label: string;
}

export function captureProgress(state: CaptureState): CaptureProgress {
  const total = PHOTO_ANGLES.length;
  const done = PHOTO_ANGLES.filter((angle) => state.covered.includes(angle)).length;
  return {
    done,
    total,
    ratio: done / total,
    label: `${done} of ${total} photos`,
  };
}

/** Total photos captured, checklist and extras together. */
export function photoCount(state: CaptureState): number {
  return state.covered.length + state.extraCount;
}

/**
 * Whether the driver may proceed to signing.
 *
 * Mirrors the server rule: all eight required evidence slots.
 */
export function canProceedToSign(state: CaptureState): boolean {
  return PHOTO_ANGLES.every((angle) => state.covered.includes(angle));
}

/**
 * Whether the driver may FINISH — sign and queue the inspection.
 *
 * Strictly stronger than `canProceedToSign`, which is left untouched: it is the
 * eight-angle server rule and other code reads it as exactly that. Finishing
 * additionally requires the vehicle's condition to have been STATED — by
 * recording an exception, by affirmatively reporting none, or by recording a
 * visibility limitation.
 *
 * THREE ways, not two (owner ruling, §18 item 10). The clean claim is refused
 * while a chip is ticked, so a two-way predicate would have left the driver who
 * honestly ticked "Dark" unable to sign at all unless they either retracted the
 * chip or invented a mark. Both of those are worse records than the truth, and
 * a gate that pays for compliance in falsified evidence is not a gate. What the
 * chip cannot do is make the vehicle CLEAN — that stays `attested`, and nothing
 * here widens it.
 *
 * This is Layer 1 of the anti-stranding design: `sign-inspection` is never
 * MINTED unsatisfied, so the server-side refusal that a later PR turns on is a
 * backstop the mobile client cannot normally reach. A refusal a driver could
 * meet with no way to satisfy it is defect class C-26.
 */
export function canFinish(state: CaptureState): boolean {
  return (
    canProceedToSign(state) &&
    (state.damageCount > 0 || state.attested || state.conditionsRecorded)
  );
}

/**
 * What to tell the driver before they sign, if anything.
 *
 * Returns null when every required slot is complete AND the condition has been
 * stated. Missing photos are named first: they are the larger job, and a driver
 * told to record a condition they cannot yet attest to — the clean claim needs
 * all eight angles — would be sent to a control that refuses them.
 */
export function preSignWarning(state: CaptureState): string | null {
  const missing = PHOTO_ANGLES.filter((angle) => !state.covered.includes(angle));
  if (missing.length === 0) {
    // The same three-way test `canFinish` uses. Split into two predicates and
    // the driver meets a warning banner over a Finish button that works, or —
    // far worse — a silent Finish behind a warning that says they still owe
    // something (defect class C-17, the fix that misses a caller).
    return state.damageCount > 0 || state.attested || state.conditionsRecorded
      ? null
      : "Record the vehicle's condition before signing.";
  }
  const names = missing.map((angle) => PHOTO_ANGLE_LABELS[angle]);
  const list =
    names.length <= 2
      ? names.join(" and ")
      : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
  return `Missing ${list}. Capture every required photo before signing.`;
}

/** Step ordering helper for the shell's back button and progress dots. */
export function stepIndex(step: CaptureStep): number {
  return STEP_ORDER.indexOf(step);
}

export const CAPTURE_STEPS: readonly CaptureStep[] = STEP_ORDER;
