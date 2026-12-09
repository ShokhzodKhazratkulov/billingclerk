/**
 * PTI day/duration/streak math — pure, unit-tested, ZERO server imports (only
 * date-utils.ts, the app's one date-day authority). Kept separate from
 * pti.ts so this logic is directly testable without the fakeTx machinery the
 * DB-touching submit path needs.
 */
import {
  addDaysUTC,
  startOfDayUTC,
  toDayStringInTimeZone,
  toDayStringUTC,
} from "@/lib/date-utils";

/**
 * UTC-midnight day identity for a PTI submission. The client MAY supply an
 * explicit override (e.g. a graveyard-shift PTI completed just after
 * midnight but conceptually "yesterday's" shift); absent that, the day is
 * derived from completedAt.
 */
export function ptiShiftDate(completedAt: Date, override?: Date | null): Date {
  return startOfDayUTC(override ?? completedAt);
}

/**
 * A shift day is only credible when it is the server-receipt day or the day
 * before (the graveyard-shift case above). Anything else — including an
 * Invalid Date from unparseable client input — is rejected, NOT clamped:
 * shiftDate defines a DVIR compliance record (49 CFR 396.11) and feeds the
 * streak, so an unbounded client-controlled day would let a driver backdate
 * federal inspection records and fabricate streaks in one sitting
 * (adversarial review #328 F1). receivedAt is the server wall clock — the
 * client never influences the window itself.
 */
export function isValidPtiShiftDate(
  shiftDate: Date,
  receivedAt: Date,
  timeZone = "UTC"
): boolean {
  const time = shiftDate.getTime();
  if (Number.isNaN(time)) return false;
  let todayKey: string;
  try {
    todayKey = toDayStringInTimeZone(receivedAt, timeZone);
  } catch {
    return false;
  }
  const today = new Date(`${todayKey}T00:00:00.000Z`);
  const yesterday = addDaysUTC(today, -1);
  return time === today.getTime() || time === yesterday.getTime();
}

/** Driver-local day key used by the due card and sent back with submission. */
export function currentPtiShiftDay(receivedAt: Date, timeZone: string): string {
  return toDayStringInTimeZone(receivedAt, timeZone);
}

/**
 * Server-side duration clamp: completedAt - startedAt, bounded to a single
 * calendar day's worth of seconds (0..86400). A negative delta (clock skew,
 * out-of-order timestamps) clamps to 0; an absurdly long delta (a stalled
 * draft resumed hours later) clamps to 86400 rather than reporting a
 * multi-day "inspection". Never trust the client's own arithmetic here (C-5).
 */
export function clampPtiDurationSec(startedAt: Date, completedAt: Date): number {
  const rawSec = Math.round((completedAt.getTime() - startedAt.getTime()) / 1000);
  if (Number.isNaN(rawSec)) return 0;
  return Math.min(Math.max(rawSec, 0), 86_400);
}

/** Server-enforced quick-submission threshold. Sub-60s inspections are still
 *  accepted and stored — this only flags them for the (future) admin read
 *  surface. Derived at READ time, never a stored column (C-4: derive, don't
 *  duplicate a stored fact that a threshold change would then need a
 *  backfill to correct). */
export const PTI_QUICK_THRESHOLD_SEC = 60;
export function isPtiFlaggedQuick(durationSec: number): boolean {
  return durationSec < PTI_QUICK_THRESHOLD_SEC;
}

/**
 * Consecutive-day PTI streak from a SET of UTC "YYYY-MM-DD" day strings —
 * deliberately a Set, never a positional array walk: two same-day
 * submissions (a PreTrip and a PostTrip, or a corrected resubmit) must not
 * break the count, and the Set naturally collapses the duplicate.
 *
 * Grace: if TODAY has no PTI yet, the streak still counts back through
 * yesterday (a driver mid-morning hasn't broken their streak just because
 * today isn't over) — but the moment two consecutive days are both missing,
 * the streak is 0. `today` is injectable for tests; defaults to the real
 * clock.
 */
export function computePtiStreak(days: ReadonlySet<string>, today: Date = new Date()): number {
  const todayStr = toDayStringUTC(today);
  let anchor = today;
  if (!days.has(todayStr)) {
    const yesterday = addDaysUTC(today, -1);
    if (!days.has(toDayStringUTC(yesterday))) return 0;
    anchor = yesterday;
  }

  let streak = 0;
  let cursor = anchor;
  while (days.has(toDayStringUTC(cursor))) {
    streak += 1;
    cursor = addDaysUTC(cursor, -1);
  }
  return streak;
}
