import type { InspectionCondition } from './repository';

export const CONDITIONS: { value: InspectionCondition; label: string }[] = [
  { value: 'Dark', label: 'Dark' },
  { value: 'Rain', label: 'Rain' },
  { value: 'Snow', label: 'Snow' },
  { value: 'DirtyVehicle', label: 'Dirty vehicle' },
];

/**
 * The words on the chip the driver actually tapped.
 *
 * A refusal that names a condition has to name it the way the button does, or
 * the driver is hunting for a control that is not on the screen. Derived from
 * `CONDITIONS` rather than from `INSPECTION_CONDITION_LABELS` for exactly that
 * reason: the shared table spells the delivery-document label ("Dirty Vehicle")
 * and this one spells the chip ("Dirty vehicle"), and the refusal belongs to the
 * chip. An unrecognised token — a stored session from a future build, or a
 * corrupted one — falls back to itself rather than vanishing from the sentence:
 * an unnameable blocker is worse than an ugly one.
 */
export function conditionChipLabel(value: string): string {
  return CONDITIONS.find((option) => option.value === value)?.label ?? value;
}

/**
 * The chips actually worth naming, blanks dropped.
 *
 * Exported alongside the joined string so callers take their SINGULAR/PLURAL
 * from the same list the sentence names. Counting `session.conditions` directly
 * gets that wrong the moment a stored array carries an empty entry: the list
 * would read "Rain" while the sentence around it said "those conditions".
 */
export function conditionChipNames(values: readonly string[]): string[] {
  return values
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .map(conditionChipLabel);
}

/**
 * "Dark", "Dark and Rain", "Dark, Rain and Snow" — an English list, oxford-free
 * because the app's other refusals are.
 */
export function conditionChipList(values: readonly string[]): string {
  const labels = conditionChipNames(values);
  if (labels.length === 0) return '';
  if (labels.length === 1) return labels[0];
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/**
 * The one sentence both the button and the durable write refuse with.
 *
 * Single authority for the same reason `conditionsForbidCleanClaim` is: the
 * screen's disabled-button copy and the repository's thrown message are the
 * SAME refusal reaching the driver by two routes, and a driver who sees two
 * different explanations for one blocked button learns the app is guessing.
 */
export function cleanClaimBlockedByConditions(values: readonly string[]): string {
  const names = conditionChipNames(values);
  const one = names.length === 1;
  return (
    `You marked ${conditionChipList(values)}. A vehicle inspected in ` +
    `${one ? 'that condition' : 'those conditions'} cannot be reported clean. ` +
    `Clear ${one ? 'it if it no longer applies' : 'them if they no longer apply'}, ` +
    `or mark what you found.`
  );
}
