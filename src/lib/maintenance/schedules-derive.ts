/**
 * THE due-state authority for preventive maintenance (FLT-4′): a schedule's
 * next service and its state are a pure function of the schedule's stored
 * baseline (lastServiceOn / lastServiceOdometer), its intervals, and the
 * unit's LATEST odometer reading — never a stored column (C-31: a stored
 * next-due goes stale the moment a DVIR lands). The /fleet strip, the unit
 * page and the compliance page all call this ONE function.
 *
 * Days and miles are evaluated independently; the worse one wins. A schedule
 * whose interval has no baseline (never serviced) is `unknown` — honest, not
 * green (C-18: the screen must say "no baseline", never imply "on schedule").
 *
 * ZERO-SERVER-IMPORT: date-utils + vocabulary only.
 */
import { addDaysUTC, daysUntilDue, parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import { PM_LEAD_DAYS, PM_LEAD_MILES, type ScheduleState } from "./vocabulary";

export interface ScheduleLike {
  intervalMiles: number | null;
  intervalDays: number | null;
  lastServiceOn: Date | string | null;
  lastServiceOdometer: number | null;
}
export type OdometerSource = "work-order" | "dvir" | "fuel" | "typed";
export interface OdometerReading {
  miles: number;
  /** YYYY-MM-DD of the reading. */
  asOf: string;
  source: OdometerSource;
}
export interface ScheduleStatus {
  state: ScheduleState;
  dueOn: string | null;
  /** Negative = overdue by that many days. */
  daysRemaining: number | null;
  dueAtMiles: number | null;
  /** Negative = overdue by that many miles; null when no reading exists. */
  milesRemaining: number | null;
  reading: OdometerReading | null;
}

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  if (value instanceof Date) return value;
  return parseDateDayStrict(value) ?? (Number.isNaN(Date.parse(value)) ? null : new Date(value));
}

export function deriveScheduleStatus(schedule: ScheduleLike, reading: OdometerReading | null, now: Date = new Date()): ScheduleStatus {
  const last = toDate(schedule.lastServiceOn);
  const dueOnDate = last && schedule.intervalDays !== null ? addDaysUTC(last, schedule.intervalDays) : null;
  const daysRemaining = dueOnDate ? daysUntilDue(dueOnDate, now) : null;
  const dueAtMiles =
    schedule.lastServiceOdometer !== null && schedule.intervalMiles !== null
      ? schedule.lastServiceOdometer + schedule.intervalMiles
      : null;
  const milesRemaining = dueAtMiles !== null && reading ? dueAtMiles - reading.miles : null;

  let state: ScheduleState;
  if ((daysRemaining !== null && daysRemaining < 0) || (milesRemaining !== null && milesRemaining < 0)) state = "overdue";
  else if ((daysRemaining !== null && daysRemaining <= PM_LEAD_DAYS) || (milesRemaining !== null && milesRemaining <= PM_LEAD_MILES)) state = "due-soon";
  else if (daysRemaining !== null || milesRemaining !== null) state = "ok";
  else state = "unknown";

  return {
    state,
    dueOn: dueOnDate ? toDayStringUTC(dueOnDate) : null,
    daysRemaining,
    dueAtMiles,
    milesRemaining,
    reading,
  };
}

/** The newest reading wins; on the same day a work-order close beats a DVIR
 *  beats a fuel receipt beats a typed value (the closer the hand to the dash,
 *  the better). */
const SOURCE_RANK: Record<OdometerSource, number> = { "work-order": 0, dvir: 1, fuel: 2, typed: 3 };
export function pickLatestReading(candidates: ReadonlyArray<OdometerReading>): OdometerReading | null {
  let best: OdometerReading | null = null;
  for (const c of candidates) {
    if (!best || c.asOf > best.asOf || (c.asOf === best.asOf && SOURCE_RANK[c.source] < SOURCE_RANK[best.source])) best = c;
  }
  return best;
}

export function needsAttention(state: ScheduleState): boolean {
  return state === "overdue" || state === "due-soon";
}
