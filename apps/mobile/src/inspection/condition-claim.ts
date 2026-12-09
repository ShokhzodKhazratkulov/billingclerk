import type { ConditionSummary } from './condition-repository';

export interface ConditionCoverage {
  /** Vehicles the SERVER reports as signed for this phase. Never derived from
   *  the presence of a durable session — a session exists after the first
   *  photo, and "a photo was taken" is not "this vehicle was inspected". */
  inspected: number;
  /** Vehicles still accountable on the load: the current manifest minus the
   *  ones dispatch has released. A waived vehicle is not evidence anybody owes,
   *  so leaving it in the denominator would keep the closeout claiming work is
   *  outstanding after the load is genuinely finished. */
  total: number;
}

/**
 * The sentence a driver signs off on at stop closeout.
 *
 * The denominator comes from the LOAD's vehicle list, never from how many
 * durable sessions happen to exist. Absence of a session is absence of
 * evidence, not evidence of cleanliness — asserting "no exceptions" over a
 * vehicle nobody inspected is the exact false claim this surface exists to
 * prevent, and it is the one that survives onto a legal document.
 *
 * A load with no per-vehicle rows is a legacy single-VIN load, so the floor is
 * one vehicle. Zero would make the clean sentence vacuously true and print
 * "No condition exceptions recorded for 0 vehicles."
 */
export function conditionClaimSentence(
  summary: ConditionSummary,
  coverage: ConditionCoverage
): string {
  const total = Math.max(1, coverage.total);
  const vehicleWord = (count: number) => (count === 1 ? 'vehicle' : 'vehicles');

  if (summary.marks > 0) {
    return `${summary.marks} condition exception${
      summary.marks === 1 ? '' : 's'
    } recorded across ${summary.vehiclesWithMarks} of ${total} ${vehicleWord(total)}.`;
  }
  if (coverage.inspected < total) {
    const missing = total - coverage.inspected;
    // Reworded away from "Condition not yet recorded" so a driver can tell this
    // apart at a glance from the next branch. This one is about INSPECTION
    // coverage — a server-signed vehicle count — not about the condition claim.
    return `${missing} ${vehicleWord(missing)} not yet inspected.`;
  }
  if (summary.attestedVehicles < total) {
    // Inspected, no marks, and nobody said the vehicle was clean. This is the
    // state that used to be indistinguishable from a genuinely clean car, and
    // naming it is most of the evidentiary value of the whole change.
    const silent = total - summary.attestedVehicles;
    return `${silent} ${vehicleWord(silent)} inspected but condition not stated.`;
  }
  return `No condition exceptions recorded for ${total} ${vehicleWord(total)}.`;
}
