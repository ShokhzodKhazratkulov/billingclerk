/**
 * Date-range preset computation — pure, dependency-free (Intl/native Date only;
 * date-fns is NOT a direct dependency of this repo, so we do not import it).
 *
 * DATE-DAY CONTRACT (must agree with src/lib/date-utils.ts, the app's day
 * authority): a "date-day" is the ISO date-only string "YYYY-MM-DD" — the same
 * shape pickup/due/delivery days are stored in and that `formatDateUTC` /
 * `dayNumberUTC` consume. Presets are computed against a `now` instant using
 * that instant's UTC calendar components (matching dayNumberUTC), so the
 * boundaries never drift a day for hosts west or east of UTC. Weeks are
 * Monday–Sunday (ISO week), the convention BillingClerk's loadboard uses.
 *
 * Every boundary date is emitted as a UTC date-only string via `toDayString`,
 * so a preset range plugged straight into the pickers/date-utils cannot
 * disagree with the late/aging math computed from the same values.
 */

/** A date-day range, inclusive on both ends. Ends are "YYYY-MM-DD" strings. */
export type PresetRange = { from: string; to: string };

/** Stable identifiers for the preset rail (order = display order). */
export type PresetId =
  | "this-week"
  | "last-week"
  | "this-month"
  | "last-month"
  | "last-30-days"
  | "ytd";

/** Human labels for the rail, keyed by id. */
export const PRESET_LABELS: Record<PresetId, string> = {
  "this-week": "This week",
  "last-week": "Last week",
  "this-month": "This month",
  "last-month": "Last month",
  "last-30-days": "Last 30 days",
  ytd: "Year to date",
};

/** Display order for the rail. */
export const PRESET_ORDER: readonly PresetId[] = [
  "this-week",
  "last-week",
  "this-month",
  "last-month",
  "last-30-days",
  "ytd",
] as const;

/**
 * Format a Date as the app's date-day string using its UTC components — never
 * local, so it agrees with dayNumberUTC/formatDateUTC. All the helpers below
 * build their boundary Dates from UTC components too, so this is loss-free.
 */
export function toDayString(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// A UTC-midnight Date for the calendar day `now` falls on. Every computation
// starts here so time-of-day and host TZ can never shift a boundary.
function utcMidnight(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
}

// 0=Mon … 6=Sun (ISO). JS getUTCDay() is 0=Sun … 6=Sat.
function isoWeekday(d: Date): number {
  return (d.getUTCDay() + 6) % 7;
}

function addUTCDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setUTCDate(r.getUTCDate() + n);
  return r;
}

/** Monday of the ISO week containing `d` (UTC midnight). */
function startOfISOWeek(d: Date): Date {
  return addUTCDays(d, -isoWeekday(d));
}

/** First day of `d`'s month (UTC midnight). */
function startOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/** Last day of `d`'s month (UTC midnight). */
function endOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
}

/**
 * Compute a single preset's inclusive date-day range against `now`
 * (defaults to the current instant). Pure and deterministic given `now`.
 */
export function computePreset(id: PresetId, now: Date = new Date()): PresetRange {
  const today = utcMidnight(now);

  switch (id) {
    case "this-week": {
      const from = startOfISOWeek(today);
      return { from: toDayString(from), to: toDayString(addUTCDays(from, 6)) };
    }
    case "last-week": {
      const thisWeekStart = startOfISOWeek(today);
      const from = addUTCDays(thisWeekStart, -7);
      return { from: toDayString(from), to: toDayString(addUTCDays(from, 6)) };
    }
    case "this-month": {
      return { from: toDayString(startOfMonth(today)), to: toDayString(endOfMonth(today)) };
    }
    case "last-month": {
      const lastMonth = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)
      );
      return {
        from: toDayString(startOfMonth(lastMonth)),
        to: toDayString(endOfMonth(lastMonth)),
      };
    }
    case "last-30-days": {
      // Inclusive of today: today plus the 29 days before it = 30 calendar days.
      return { from: toDayString(addUTCDays(today, -29)), to: toDayString(today) };
    }
    case "ytd": {
      const from = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
      return { from: toDayString(from), to: toDayString(today) };
    }
  }
}

/** All presets, in display order — convenient for rendering the rail. */
export function computeAllPresets(
  now: Date = new Date()
): { id: PresetId; label: string; range: PresetRange }[] {
  return PRESET_ORDER.map((id) => ({
    id,
    label: PRESET_LABELS[id],
    range: computePreset(id, now),
  }));
}
