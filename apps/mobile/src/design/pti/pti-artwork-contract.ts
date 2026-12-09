import type { PtiAnswer, DefectSummary } from '@/pti/pti-domain';

export type PtiOutcomeMark = 'pass' | 'defect' | 'critical';

/** A picture of a check must never imply an unanswered or skipped item passed. */
export function ptiAnswerMark(answer: PtiAnswer | undefined): PtiOutcomeMark | null {
  if (!answer || answer.result === 'NA') return null;
  if (answer.result === 'Pass') return 'pass';
  return answer.severity === 'OutOfService' ? 'critical' : 'defect';
}

export function ptiVerdictMark(defects: DefectSummary): PtiOutcomeMark {
  if (defects.hasOutOfService) return 'critical';
  return defects.hasDefects ? 'defect' : 'pass';
}

// The numbers in the supplied drawing refer to this exact physical walk.
// A legacy, reordered, or customized checklist must not show a misleading map.
const MAP_ZONE_ORDER = [
  'cab_running', 'front_engine', 'walk_around',
  'decks_hydraulics', 'securement_height',
] as const;

export function ptiWalkMapMatches(zones: readonly { key: string }[]): boolean {
  return zones.length === MAP_ZONE_ORDER.length &&
    zones.every((zone, index) => zone.key === MAP_ZONE_ORDER[index]);
}
