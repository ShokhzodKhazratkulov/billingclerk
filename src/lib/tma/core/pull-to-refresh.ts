/**
 * Pull-to-refresh gesture math — pure, so the thresholds are testable and the
 * same feel ports to React Native.
 *
 * The rules that make this feel native rather than twitchy:
 *  - Only arms at the very top of the list, so it never fights a normal scroll.
 *  - Resistance: the indicator moves a fraction of the finger, which is what
 *    makes a rubber-band pull feel attached to the content.
 *  - Triggers on RELEASE past a threshold, never mid-drag, so a driver can
 *    change their mind by pulling back.
 */

export const PULL_THRESHOLD_PX = 64;
export const PULL_MAX_PX = 96;
/** Finger travel is damped to this fraction — 1 would feel weightless. */
export const PULL_RESISTANCE = 0.5;

export interface PullState {
  /** Where the finger went down, or null when the gesture is not armed. */
  startY: number | null;
  /** Damped distance the indicator has travelled. */
  distance: number;
  active: boolean;
}

export function initialPullState(): PullState {
  return { startY: null, distance: 0, active: false };
}

/**
 * Arm the gesture. Only at scrollTop 0: starting a pull mid-list would hijack
 * a scroll the driver meant to continue.
 */
export function pullStart(state: PullState, y: number, scrollTop: number): PullState {
  if (scrollTop > 0) return state.startY === null ? state : initialPullState();
  return { startY: y, distance: 0, active: false };
}

/**
 * Track the finger. Upward movement disarms rather than producing a negative
 * distance, so a pull that turns into a scroll stops pretending to be a pull.
 */
export function pullMove(state: PullState, y: number): PullState {
  if (state.startY === null) return state;
  const raw = y - state.startY;
  if (raw <= 0) return { ...state, distance: 0, active: false };
  const distance = Math.min(PULL_MAX_PX, raw * PULL_RESISTANCE);
  return { ...state, distance, active: distance > 0 };
}

/** True when releasing here should refresh. */
export function shouldRefresh(state: PullState): boolean {
  return state.distance >= PULL_THRESHOLD_PX;
}

export function pullEnd(): PullState {
  return initialPullState();
}

/** 0–1 progress toward the threshold, for the indicator's rotation/opacity. */
export function pullProgress(state: PullState): number {
  return Math.min(1, state.distance / PULL_THRESHOLD_PX);
}
