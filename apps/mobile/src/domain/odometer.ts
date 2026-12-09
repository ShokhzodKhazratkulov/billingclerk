/**
 * One authority for reading an odometer off a driver's keyboard.
 *
 * There were two. PTI parsed the field with bounds and threw on garbage; the
 * vehicle inspection parsed it with `Number.isSafeInteger(parsed) ? parsed :
 * null`, which turns "12o,000" into a silently stored `null` and accepts a
 * negative reading. A driver who mistypes then signs an inspection whose
 * odometer says nothing, and nothing on the screen ever said so.
 *
 * The bound matches the server's (0 to 2,000,000), so a typo fails on-device
 * instead of round-tripping to a 400.
 *
 * Zero native and zero server imports (C-8): this is pure text-to-number.
 */

export const ODOMETER_MAX = 2_000_000;

export type OdometerRejection = 'not-a-whole-number' | 'out-of-range';

export interface OdometerReading {
  /** null means "the driver has not entered anything yet", which is a real and
   *  distinct state from "the driver entered something unusable". */
  value: number | null;
}

export class OdometerInputError extends Error {
  readonly rejection: OdometerRejection;

  constructor(rejection: OdometerRejection) {
    super(odometerRejectionMessage(rejection));
    this.name = 'OdometerInputError';
    this.rejection = rejection;
  }
}

export function odometerRejectionMessage(rejection: OdometerRejection): string {
  return rejection === 'not-a-whole-number'
    ? 'Odometer must be a whole number of miles.'
    : `Odometer must be between 0 and ${ODOMETER_MAX.toLocaleString('en-US')}.`;
}

/**
 * Classify the field without throwing. Screens use this to show an inline error
 * as the driver types, which is what "validate at capture time" means: the
 * complaint arrives at the odometer, not at the end of the inspection.
 */
export function classifyOdometerInput(text: string): OdometerRejection | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return 'not-a-whole-number';
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < 0 || value > ODOMETER_MAX) {
    return 'out-of-range';
  }
  return null;
}

/**
 * Parse for persistence. Throws on unusable input rather than degrading it to
 * `null`, so no caller can store "unreadable" and "not entered" as the same
 * fact.
 */
export function parseOdometerInput(text: string): number | null {
  const rejection = classifyOdometerInput(text);
  if (rejection) throw new OdometerInputError(rejection);
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : Number.parseInt(trimmed, 10);
}
