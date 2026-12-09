import {
  addDaysUTC,
  dateDayStartInTimeZone,
  parseDateDayStrict,
  toDayStringInTimeZone,
  toDayStringUTC,
} from "./date-utils";

export const SETTLEMENT_BUSINESS_TIME_ZONE = "America/New_York";

/** YYYY-MM-DD for settlement date controls. */
export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Default weekly settlement window in the operation's business calendar.
 *
 * `Date.now() - N * 86_400_000` is not calendar arithmetic: it names the UTC
 * day (which is already tomorrow during a New York evening) and crosses DST in
 * elapsed hours rather than local days. Resolve "today" in the explicit
 * business zone first, then walk date-only UTC values. Because both bounds are
 * inclusive, a seven-day window starts six calendar days before its end; using
 * `-7` creates eight days and makes consecutive weekly statements overlap.
 */
export function settlementPeriodDefaults(
  now: Date = new Date(),
  timeZone: string = SETTLEMENT_BUSINESS_TIME_ZONE
): { periodStart: string; periodEnd: string } {
  const periodEnd = toDayStringInTimeZone(now, timeZone);
  const parsedEnd = parseDateDayStrict(periodEnd);
  if (!parsedEnd) {
    // `toDayStringInTimeZone` produces a semantic YYYY-MM-DD. Keep the guard
    // loud if an engine ever violates that contract instead of guessing a day.
    throw new RangeError(`Could not resolve settlement day in time zone ${timeZone}`);
  }
  return {
    periodStart: toDayStringUTC(addDaysUTC(parsedEnd, -6)),
    periodEnd,
  };
}

/**
 * Inclusive instant window used to decide which timestamped work belongs to a
 * displayed settlement period. Statement headers remain canonical UTC date-day
 * values; only source eligibility uses the operation's business-day boundary.
 */
export function settlementEligibilityPeriod(
  periodStart: string,
  periodEnd: string,
  timeZone: string = SETTLEMENT_BUSINESS_TIME_ZONE
): { start: Date; end: Date } | null {
  const parsedStart = parseDateDayStrict(periodStart);
  const parsedEnd = parseDateDayStrict(periodEnd);
  if (!parsedStart || !parsedEnd || parsedStart > parsedEnd) return null;

  const start = dateDayStartInTimeZone(periodStart, timeZone);
  const nextDay = toDayStringUTC(addDaysUTC(parsedEnd, 1));
  const endExclusive = dateDayStartInTimeZone(nextDay, timeZone);
  if (!start || !endExclusive || start >= endExclusive) return null;
  return { start, end: new Date(endExclusive.getTime() - 1) };
}

/** URL codec for a semantic YYYY-MM-DD settlement period bound. */
export const settlementDateCodec = {
  encode: (s: string) => s || null,
  decode: (s: string) => (parseDateDayStrict(s) ? s : null),
};
