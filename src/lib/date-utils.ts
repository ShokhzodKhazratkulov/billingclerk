/**
 * Whole-day UTC index — the SINGLE authority for day-granular date math across
 * the app (AR cron, revenue buckets, Telegram reports, the AR days-remaining
 * chip). Comparing day-numbers (not instants) means a load is "due"/"late" on a
 * calendar day regardless of time-of-day, and using UTC components consistently
 * for both "today" and the stored dueDate keeps the diff from drifting by a day.
 *
 * Was duplicated in 3+ files (cron/billing, analytics/revenue, telegram/reports);
 * consolidated here so a days-remaining chip can never silently disagree with the
 * cron's overdue math (the predicate-drift class the P-wiring audit fixed).
 */
export function dayNumberUTC(d: Date): number {
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000);
}

/**
 * Signed days from today (UTC) until `due`: positive = N days remaining, 0 = due
 * today, negative = N days overdue. Null when there's no due date. One helper so
 * every "due in / overdue by" surface reads the same number.
 */
export function daysUntilDue(due: Date | string | null | undefined, now: Date = new Date()): number | null {
  if (!due) return null;
  const d = new Date(due);
  if (isNaN(d.getTime())) return null;
  return dayNumberUTC(d) - dayNumberUTC(now);
}

/**
 * Format a date-day value for DISPLAY (P-TIER3.9). Date-only strings
 * ("2026-07-01" — how pickup/due/delivery days are stored) parse as UTC
 * midnight, so formatting them in the browser's LOCAL zone shows the previous
 * day for any user west of UTC. Formatting in UTC displays the calendar day
 * the value actually names — and agrees with dayNumberUTC, the app's
 * day-math authority, so a rendered date can never contradict the late/aging
 * logic computed from the same value.
 */
export function formatDateUTC(
  d: Date | string | null | undefined,
  opts?: Intl.DateTimeFormatOptions
): string {
  if (!d) return "—";
  const date = new Date(d);
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
}

/** Parse an optional date-day at a validated API boundary; empty means unset. */
export function parseDateDay(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Add `n` calendar days (UTC) and return a NEW Date — the input is never
 * touched. Contrast with calculateDueDate below, which deliberately mutates
 * its working date in place as it walks business days; do NOT lean on that
 * mutation style here. Week Board builds its Mon–Sun columns by mapping over
 * a shared week-start, so an in-place add would corrupt every later column.
 */
export function addDaysUTC(d: Date, n: number): Date {
  const out = new Date(d);
  out.setUTCDate(out.getUTCDate() + n);
  return out;
}

/** Add signed calendar years in UTC without mutating the input. Native UTC
 * normalization is intentional: shifting Feb 29 into a non-leap year lands
 * on Mar 1, matching `Date.UTC(year, month, day)` and avoiding host-TZ drift. */
export function addYearsUTC(d: Date, n: number): Date {
  const out = new Date(d);
  out.setUTCFullYear(out.getUTCFullYear() + n);
  return out;
}

/**
 * Monday 00:00:00.000 UTC of the week containing `d` — the Week Board's
 * bucketing key. getUTCDay() numbers Sunday=0, so the days-since-Monday
 * offset is (getUTCDay()+6)%7, which puts a Sunday in the PRECEDING Monday's
 * week. Idempotent: mondayUTC(mondayUTC(x)) is the same instant, so it's safe
 * to normalize an already-normalized week key.
 */
export function mondayUTC(d: Date): Date {
  const offset = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - offset));
}

/**
 * "YYYY-MM-DD" of the UTC calendar day `d` falls on — the named authority for
 * the toISOString().slice(0, 10) idiom scattered inline around the codebase.
 * UTC components keep it in agreement with dayNumberUTC/formatDateUTC (a
 * local-zone slice would name the previous day west of UTC).
 */
export function toDayStringUTC(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Strict semantic YYYY-MM-DD parser. JS Date alone normalizes impossible days
 *  (2026-02-30 → Mar 2); this round-trip rejects those at trust boundaries. */
export function parseDateDayStrict(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return date;
}

/**
 * "YYYY-MM-DD" of the calendar day `d` falls on in an explicit IANA time
 * zone. This is the non-UTC companion to `toDayStringUTC` and the single
 * authority for product rules that explicitly use a driver or organization
 * time zone.
 *
 * `formatToParts` avoids relying on locale-specific output ordering, so the
 * wire key stays stable across Node, Hermes, and browsers. Unknown zones throw
 * `RangeError`; trust-boundary callers must reject them rather than silently
 * use the host machine's zone.
 */
export function toDayStringInTimeZone(d: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  }).formatToParts(d);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new RangeError(`Could not resolve calendar day in time zone ${timeZone}`);
  }
  return `${year}-${month}-${day}`;
}

/** Fresh form defaults must agree with the date picker's local Today. Stored
 * date-only values continue to use toDayStringUTC when loaded for editing. */
export function localCalendarDay(
  d: Date = new Date(),
  timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  return toDayStringInTimeZone(d, timeZone);
}

/** Empty bounds are open-ended; provided dates must be real, ordered calendar days. */
export function validDateRange(from?: string | null, to?: string | null): boolean {
  const start = from ? parseDateDayStrict(from) : null;
  const end = to ? parseDateDayStrict(to) : null;
  if ((from && !start) || (to && !end)) return false;
  return !start || !end || dayNumberUTC(start) <= dayNumberUTC(end);
}

/**
 * Resolve the first instant of a semantic YYYY-MM-DD in an explicit IANA time
 * zone. The returned Date is an instant in UTC, but its calendar fields in
 * `timeZone` are exactly 00:00:00 on the requested day.
 *
 * Date-only business periods cannot use `new Date(day)` because that means UTC
 * midnight and cuts an American business day short during the UTC-next-day
 * evening. Iterating from UTC midnight through `Intl.DateTimeFormat` keeps the
 * conversion dependency-free and lets each boundary resolve its own DST offset.
 */
export function dateDayStartInTimeZone(value: string, timeZone: string): Date | null {
  const parsed = parseDateDayStrict(value);
  if (!parsed) return null;

  let candidateMs = parsed.getTime();
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      second: "2-digit",
      timeZone,
      year: "numeric",
    });
  } catch {
    return null;
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = formatter.formatToParts(new Date(candidateMs));
    const values = new Map(parts.map((part) => [part.type, part.value]));
    const numberParts = ["year", "month", "day", "hour", "minute", "second"] as const;
    const numbers = numberParts.map((part) => Number(values.get(part)));
    if (!numbers.every(Number.isInteger)) return null;
    const [year, month, day, hour, minute, second] = numbers;

    const displayedAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    const correctionMs = parsed.getTime() - displayedAsUtc;
    if (correctionMs === 0) {
      const candidate = new Date(candidateMs);
      return toDayStringInTimeZone(candidate, timeZone) === value ? candidate : null;
    }
    candidateMs += correctionMs;
  }
  return null;
}

/**
 * First instant of the UTC calendar month containing `d` — the 1st at 00:00:00.000
 * UTC. The month-granularity authority for the QBO P&L expense cache (P2-5) and any
 * other month-bucketed math, kept here so month boundaries agree with the app's UTC
 * day/week authorities above. Returns a NEW Date; `d` is never mutated.
 */
export function firstDayOfMonthUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/**
 * Midnight (00:00:00.000 UTC) of the UTC calendar day `d` falls on — the first
 * instant of that day. The boundary the Overdue auto-derive compares dueDate
 * against: `dueDate < startOfDayUTC(now)` selects rows whose due DAY is strictly
 * before today (due yesterday or earlier), matching dayNumberUTC's calendar-day
 * semantics exactly (a due-today row is NOT past due). Returns a NEW Date; `d` is
 * never mutated.
 */
export function startOfDayUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/**
 * The day-of-month (1–31) of the UTC calendar day `d` falls on — plain getUTCDate,
 * named so month-boundary gates read as intent, not a raw component access. Used by
 * the ArSnapshot cron gate (capture the prior month's close only in the first few
 * UTC days of a new month). UTC components keep it in agreement with the day/week
 * authorities above (a local getDate() could name a different day west/east of UTC).
 */
export function dayOfMonthUTC(d: Date): number {
  return d.getUTCDate();
}

/**
 * Last instant of the UTC calendar month containing `d` — the last day at
 * 23:59:59.999 UTC (inclusive end of the month range). Uses day 0 of the NEXT
 * month, which JS normalizes to the last day of THIS month, so it lands correctly
 * for 28/29/30/31-day months (incl. Feb in leap years). New Date; input untouched.
 */
export function lastDayOfMonthUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 23, 59, 59, 999));
}

/**
 * A Date within the UTC month BEFORE the one containing `d` (the 1st of the prior
 * month, 00:00:00.000 UTC). Handles the year rollover: previousMonthUTC(Jan 2026)
 * lands in Dec 2025, because Date.UTC(year, -1, 1) normalizes month -1 to the
 * previous December. Pass the result through firstDay/lastDayOfMonthUTC for the
 * full prior-month range. New Date; input untouched.
 */
export function previousMonthUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
}

/**
 * Inclusive count of UTC calendar months spanned by [from, to] — Jan 5 → Mar 2 is
 * 3 months (Jan, Feb, Mar). Used by the P&L route to grade expense-cache coverage
 * ("N of M months synced") over a month-snapped window. Day-of-month is ignored;
 * only the year/month components count.
 */
export function monthSpanUTC(from: Date, to: Date): number {
  return (
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth()) +
    1
  );
}

/**
 * Human label for a whole-month window given its "YYYY-MM-DD" day-string bounds:
 * same month → "Jan 2026"; same year → "Jan–Mar 2026"; cross-year →
 * "Dec 2025 – Feb 2026". The P&L/expenses cards use it to show the EFFECTIVE
 * (server-snapped) period the money figures actually cover — never the raw picker
 * selection, which the server may have widened to whole months. Parses the
 * strings' Y/M components directly (no Date construction), so no TZ drift.
 * Malformed input falls back to "from – to" verbatim.
 */
const MONTH_ABBREV = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatMonthRange(fromDay: string, toDay: string): string {
  const re = /^(\d{4})-(\d{2})-\d{2}$/;
  const f = fromDay?.match(re);
  const t = toDay?.match(re);
  if (!f || !t) return `${fromDay} – ${toDay}`;
  const fy = Number(f[1]), fm = Number(f[2]);
  const ty = Number(t[1]), tm = Number(t[2]);
  if (fm < 1 || fm > 12 || tm < 1 || tm > 12) return `${fromDay} – ${toDay}`;
  if (fy === ty && fm === tm) return `${MONTH_ABBREV[fm - 1]} ${fy}`;
  if (fy === ty) return `${MONTH_ABBREV[fm - 1]}–${MONTH_ABBREV[tm - 1]} ${fy}`;
  return `${MONTH_ABBREV[fm - 1]} ${fy} – ${MONTH_ABBREV[tm - 1]} ${ty}`;
}

/**
 * True when payment terms mean pay-on-delivery: COD or "Due on Receipt".
 * Word-boundary match — a bare .includes("cod") would swallow "Code 30" →
 * due-immediately. Extracted from calculateDueDate so the Week Board's
 * Bill/COD badge and the due-date math share ONE predicate and can never
 * disagree about what counts as COD.
 */
export function isCodTerms(terms: string | null | undefined): boolean {
  if (!terms) return false;
  return /\bcod\b/i.test(terms) || /due on receipt/i.test(terms);
}

/**
 * Tri-state due-date patch semantics for PUT /api/loads (audit #5). The wire
 * must distinguish three caller intents that Prisma spells differently:
 *  - key ABSENT (undefined) → undefined — leave the stored value unchanged
 *  - null or "" → null — EXPLICIT CLEAR ("" is the DatePicker-deselect
 *    spelling; the route used to read it as falsy and silently drop the edit)
 *  - a date string → Date — set
 * An auto-calculated due date (the Delivered + payment-terms flow) wins over
 * all three: it derives from THIS request's status flip, not caller state.
 * An unparseable string resolves to undefined (leave unchanged) — never an
 * Invalid Date write.
 */
export function resolveDueDatePatch(
  incoming: string | null | undefined,
  autoCalculated?: Date
): Date | null | undefined {
  if (autoCalculated) return autoCalculated;
  if (incoming === null || incoming === "") return null;
  if (incoming === undefined) return undefined;
  const d = new Date(incoming);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * Calculates a due date based on payment terms and a reference date (usually delivery date).
 * Supports "X Business Days" and "X Days" (Net X).
 */
// Observed US federal holidays. EXTEND ANNUALLY: a year missing from this list
// silently treats its holidays as business days (due dates land a day early).
const US_HOLIDAYS_2025_2027 = [
    "2025-01-01", "2025-01-20", "2025-02-17", "2025-05-26", "2025-06-19", "2025-07-04",
    "2025-09-01", "2025-10-13", "2025-11-11", "2025-11-27", "2025-12-25",
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03",
    "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05",
    "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24"
];

// UTC components on BOTH checks — the weekday and the holiday lookup must read
// the same calendar day (a local getDay() next to a UTC toISOString() used to
// disagree near midnight on non-UTC hosts), and UTC keeps this consistent with
// dayNumberUTC, the app-wide day authority.
function isBusinessDay(date: Date): boolean {
    const day = date.getUTCDay();
    if (day === 0 || day === 6) return false;
    const dateStr = date.toISOString().split('T')[0];
    return !US_HOLIDAYS_2025_2027.includes(dateStr);
}

export function calculateDueDate(referenceDate: Date | string, paymentTerms: string): Date {
  const date = new Date(referenceDate);
  const terms = paymentTerms?.toLowerCase() || "net 30";

  const addBusinessDays = (daysToAdd: number): Date => {
    let addedDays = 0;
    while (addedDays < daysToAdd) {
      date.setUTCDate(date.getUTCDate() + 1);
      if (isBusinessDay(date)) {
        addedDays++;
      }
    }
    return date;
  };

  // Handle "X Business Days" (e.g., Quick Pay 2 Business Days)
  const bizDaysMatch = terms.match(/(\d+)\s*business\s*days/);
  if (bizDaysMatch) {
    return addBusinessDays(parseInt(bizDaysMatch[1], 10));
  }

  // COD / "Due on receipt" / the canonical dropdown value "Immediately" —
  // payable with no offset. `Immediately` is deliberately NOT part of
  // isCodTerms: payment timing and the Dispatch Bill/COD method are separate
  // facts, so an immediate BILL must not acquire a COD badge.
  if (isCodTerms(terms) || /^immediately\.?$/i.test(terms.trim())) {
    return date;
  }

  // Bare "Quick Pay" / "QuickPay" (no explicit day count) — industry-standard
  // 2 business days. (invoice.ts's old termsDays treated this as 2 CALENDAR
  // days, silently shortening weekend/holiday quick-pays.)
  if (terms.includes("quick")) {
    return addBusinessDays(2);
  }

  // Handle "Net X" or "X Days" (e.g., Net 15, 30 Days)
  const daysMatch = terms.match(/(\d+)\s*(days|net)/) || terms.match(/(net|days)\s*(\d+)/);
  if (daysMatch) {
    const daysToAdd = parseInt(daysMatch[1] === "net" || daysMatch[1] === "days" ? daysMatch[2] : daysMatch[1], 10);
    date.setUTCDate(date.getUTCDate() + daysToAdd);
    return date;
  }

  // Bare day count ("45") — a shape real loadboard-imported terms arrive in.
  const bareDays = terms.match(/^\s*(\d+)\s*$/);
  if (bareDays) {
    date.setUTCDate(date.getUTCDate() + parseInt(bareDays[1], 10));
    return date;
  }

  // Default fallback: Net 30
  date.setUTCDate(date.getUTCDate() + 30);
  return date;
}
