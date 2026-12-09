/** ZERO-SERVER-IMPORT date-day conversion for Trip list filters. */
import { addDaysUTC, parseDateDayStrict } from "@/lib/date-utils";

/**
 * A native `<input type="date">` fires `change` on every partial edit, so typing
 * "2026" emits 0002-… then 0202-… first. Those partial years reached the board
 * filter verbatim (`/trips?from=0002-08-26`) and silently matched everything:
 * year 0002 fails `parseDateDayStrict` (JS maps a 2-digit year into 19xx) so the
 * bound was DROPPED, and year 0202 parses fine but bounds nothing real. Both
 * looked like a working filter. The board now clamps to a plausible range and
 * says so — see `tripFilterDayNotice`.
 */
export const TRIP_FILTER_MIN_DAY = "2000-01-01";
export const TRIP_FILTER_MAX_DAY = "2100-12-31";
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

export type TripFilterDayState =
  | { kind: "unset" }
  | { kind: "accepted"; day: string }
  | { kind: "clamped"; day: string; requested: string }
  | { kind: "rejected"; requested: string };

/**
 * The ONE boundary that turns a user- or URL-supplied day into a filter bound.
 * A pasted `?from=0002-08-26` and a half-typed date take the identical path, so
 * hydration and typing can never disagree.
 */
export function normalizeTripFilterDay(raw: string | null | undefined): TripFilterDayState {
  const requested = (raw ?? "").trim();
  if (!requested) return { kind: "unset" };
  const shape = /^(\d{4})-(\d{2})-(\d{2})$/.exec(requested);
  if (shape) {
    const year = Number(shape[1]);
    if (year < MIN_YEAR) return { kind: "clamped", day: TRIP_FILTER_MIN_DAY, requested };
    if (year > MAX_YEAR) return { kind: "clamped", day: TRIP_FILTER_MAX_DAY, requested };
  }
  if (!parseDateDayStrict(requested)) return { kind: "rejected", requested };
  return { kind: "accepted", day: requested };
}

/** The day actually used as a bound, or null when no bound may be applied. */
export function tripFilterDay(state: TripFilterDayState): string | null {
  return state.kind === "accepted" || state.kind === "clamped" ? state.day : null;
}

/** Human explanation of any adjustment. `null` only when nothing was changed. */
export function tripFilterDayNotice(
  state: TripFilterDayState,
  label: string
): string | null {
  if (state.kind === "clamped") {
    return `“${label}” date ${state.requested} is outside ${TRIP_FILTER_MIN_DAY}–${TRIP_FILTER_MAX_DAY}. Filtering with ${state.day} instead.`;
  }
  if (state.kind === "rejected") {
    return `“${label}” date ${state.requested} is not a real calendar day, so that bound is not applied.`;
  }
  return null;
}

export function tripFilterStartIso(day: string | null): string | undefined {
  if (!day) return undefined;
  return parseDateDayStrict(day)?.toISOString();
}

export function tripFilterEndIso(day: string | null): string | undefined {
  if (!day) return undefined;
  const start = parseDateDayStrict(day);
  if (!start) return undefined;
  return new Date(addDaysUTC(start, 1).getTime() - 1).toISOString();
}
