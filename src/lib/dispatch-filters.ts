/**
 * Dispatch FILTERS (P-DISPATCH.4) — a pure filter layer over the loads array, shared
 * by the Table and the Board. Composes WITH the triage tab + search (the tab narrows
 * by lifecycle bucket, search by broker/load#; these filters narrow by driver / date
 * window / broker / lane). Everything is client-side over the loads the page already
 * holds — zero new backend, zero schema, same pattern as the rest of the cockpit.
 *
 * Date math goes through dayNumberUTC (date-utils) — the SAME whole-day authority the
 * AR cron / DSO / triage urgency use — so a "this week" boundary here can never
 * disagree with them.
 */
import { dayNumberUTC } from "./date-utils";
import { loadUrgency } from "./cockpit-engine";

/** A pickup-window preset, or a custom [from,to] day range. "any" = no date filter. */
export type DateWindow =
  | { kind: "any" }
  | { kind: "late" }
  | { kind: "today" }
  | { kind: "thisWeek" }      // Mon–Sun containing today (UTC day math)
  | { kind: "next7" }         // today .. today+6
  | { kind: "overdue" }       // pickup strictly before today (and not delivered)
  | { kind: "custom"; from: string | null; to: string | null }; // YYYY-MM-DD, inclusive

export interface DispatchFilters {
  driverIds: string[];        // empty = any driver (incl. unassigned); "" sentinel = unassigned
  brokers: string[];          // exact customerName matches; empty = any
  states: string[];           // origin OR destination state (2-letter); empty = any
  dateField: "pickupDate" | "deliveryDate";
  dateWindow: DateWindow;
  needsReviewOnly: boolean;
}

export const EMPTY_FILTERS: DispatchFilters = {
  driverIds: [],
  brokers: [],
  states: [],
  dateField: "pickupDate",
  dateWindow: { kind: "any" },
  needsReviewOnly: false,
};

/** Sentinel driverId meaning "no driver assigned" (so Unassigned is selectable in the
 *  driver filter alongside real drivers). */
export const UNASSIGNED_DRIVER = "";

/** Is the date window actually constraining anything? "any", or a custom range with
 *  no bounds picked yet, is a no-op — so it shouldn't light the Clear/pill affordance
 *  or count as an active facet (and it short-circuits in inDateWindow above). */
function dateWindowActive(w: DateWindow): boolean {
  if (w.kind === "any") return false;
  if (w.kind === "custom") return !!w.from || !!w.to;
  return true;
}

const DATE_WINDOW_KINDS = ["any", "late", "today", "thisWeek", "next7", "overdue", "custom"] as const;

/**
 * Parse a DispatchFilters JSON string from an untrusted source (the URL query
 * param behind the deep-linkable filter state). Returns null on anything
 * malformed — a bad link falls back to EMPTY_FILTERS, never a crash and never
 * a filter object with a shape the predicates don't expect.
 */
export function parseDispatchFilters(raw: string): DispatchFilters | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const strArr = (x: unknown): string[] | null =>
    Array.isArray(x) && x.every((s) => typeof s === "string") ? (x as string[]) : null;
  const driverIds = strArr(o.driverIds ?? []);
  const brokers = strArr(o.brokers ?? []);
  const states = strArr(o.states ?? []);
  if (!driverIds || !brokers || !states) return null;
  const dateField = o.dateField ?? "pickupDate";
  if (dateField !== "pickupDate" && dateField !== "deliveryDate") return null;
  const w = (o.dateWindow ?? { kind: "any" }) as Record<string, unknown>;
  if (typeof w !== "object" || w === null) return null;
  if (!DATE_WINDOW_KINDS.includes(w.kind as (typeof DATE_WINDOW_KINDS)[number])) return null;
  const dateWindow: DateWindow =
    w.kind === "custom"
      ? {
          kind: "custom",
          from: typeof w.from === "string" ? w.from : null,
          to: typeof w.to === "string" ? w.to : null,
        }
      : ({ kind: w.kind } as DateWindow);
  const needsReviewOnly = o.needsReviewOnly === true;
  return { driverIds, brokers, states, dateField, dateWindow, needsReviewOnly };
}

/** Are any filters active? Drives the "Clear" affordance + the active-pill row. */
export function hasActiveFilters(f: DispatchFilters): boolean {
  return (
    f.driverIds.length > 0 ||
    f.brokers.length > 0 ||
    f.states.length > 0 ||
    dateWindowActive(f.dateWindow) ||
    f.needsReviewOnly
  );
}

/** The number of active filter facets (for a count badge). */
export function activeFilterCount(f: DispatchFilters): number {
  return (
    (f.driverIds.length > 0 ? 1 : 0) +
    (f.brokers.length > 0 ? 1 : 0) +
    (f.states.length > 0 ? 1 : 0) +
    (dateWindowActive(f.dateWindow) ? 1 : 0) +
    (f.needsReviewOnly ? 1 : 0)
  );
}

/** Extract a US state code from a "City, ST" / "City, ST 12345" string. Returns the
 *  2-letter uppercase token after the LAST comma, or null. Origins are free-text OCR,
 *  so this is best-effort — a load with no parseable state simply won't match a state
 *  filter (it's never wrongly included). No geocoding, no schema. */
export function stateOf(s: string | null | undefined): string | null {
  if (!s) return null;
  // Free-text/OCR origins vary: "Dallas, TX", "El Paso, TX 79901", "Dallas, TX, USA",
  // "Houston, TX, United States". Taking only the LAST comma segment breaks on a
  // trailing country ("USA"/"United States" → no 2-letter state). Instead walk the
  // comma segments RIGHT-to-LEFT and return the first 2-letter [A-Z]{2} token found,
  // skipping a known country token so "TX, US" doesn't yield the bogus "US".
  // "US"/"USA"/etc are countries, NOT states — but "CA" is BOTH California and Canada.
  // We only treat a 2-letter token as a country to be SKIPPED when there's another
  // valid 2-letter token earlier to fall back to; a lone trailing "CA" stays
  // California. So: collect every [A-Z]{2} token right-to-left, then prefer the first
  // NON-country one; if they're all country-like, return the rightmost (best effort).
  const COUNTRY = new Set(["US", "USA", "CAN", "MX", "MEX", "USA."]);
  const segments = s.split(",").map((p) => p.trim()).filter(Boolean);
  const codes: string[] = [];
  for (let i = segments.length - 1; i >= 0; i--) {
    const tok = segments[i].split(/\s+/)[0]?.toUpperCase();
    if (tok && /^[A-Z]{2}$/.test(tok)) codes.push(tok);
  }
  if (codes.length === 0) return null;
  // "CA" only counts as the country when there's an earlier state code to prefer.
  const isCountry = (c: string) => COUNTRY.has(c) || (c === "CA" && codes.length > 1);
  return codes.find((c) => !isCountry(c)) ?? codes[0];
}

/** A minimal load shape these filters read (a subset of the app's Load). */
export interface FilterableLoad {
  customerName?: string | null;
  origin?: string | null;
  destination?: string | null;
  pickupDate?: string | null;
  deliveryDate?: string | null;
  driverId?: string | null;
  status?: string | null;
  needsReview?: boolean;
}

/** ISO Mon–Sun week bounds (as UTC day-numbers) for the week containing `todayDay`. */
function weekBounds(todayDay: number, now: Date): { from: number; to: number } {
  // getUTCDay: 0=Sun..6=Sat. ISO week starts Monday → offset so Mon=0.
  const dow = (now.getUTCDay() + 6) % 7;
  const from = todayDay - dow;
  return { from, to: from + 6 };
}

/** Does a load's chosen date fall inside the window? A load with no date in the chosen
 *  field is EXCLUDED by any active window (it has no position on the calendar). */
function inDateWindow(
  l: FilterableLoad,
  field: "pickupDate" | "deliveryDate",
  w: DateWindow,
  now: Date
): boolean {
  if (w.kind === "any") return true;
  if (w.kind === "late") return loadUrgency(l, now.getTime()) === "late";
  // An empty custom range (no bounds picked yet) is a no-op, not a filter — a
  // dispatcher who clicks "Custom range…" before typing a date must not have every
  // dateless load silently vanish. Return true BEFORE the null-date exclusion below.
  if (w.kind === "custom" && !w.from && !w.to) return true;
  const raw = l[field];
  if (!raw) return false;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return false;
  const day = dayNumberUTC(d);
  const today = dayNumberUTC(now);
  switch (w.kind) {
    case "today":
      return day === today;
    case "thisWeek": {
      const { from, to } = weekBounds(today, now);
      return day >= from && day <= to;
    }
    case "next7":
      return day >= today && day <= today + 6;
    case "overdue":
      // Past the chosen date and not yet delivered (a delivered load isn't "overdue").
      return day < today && l.status !== "Delivered" && l.status !== "Cancelled";
    case "custom": {
      const from = w.from ? dayNumberUTC(new Date(w.from)) : -Infinity;
      const to = w.to ? dayNumberUTC(new Date(w.to)) : Infinity;
      return day >= from && day <= to;
    }
  }
}

/**
 * The single predicate every filtered surface reads. AND across facets (a load must
 * pass driver AND broker AND state AND date), OR within a facet (any of the selected
 * drivers). State matches origin OR destination (a load TO Texas is a "TX load" too).
 */
export function passesDispatchFilters(
  l: FilterableLoad,
  f: DispatchFilters,
  now: number = Date.now()
): boolean {
  // Driver facet — "" sentinel matches an unassigned load; a real id matches that id.
  if (f.driverIds.length > 0) {
    const ld = l.driverId || UNASSIGNED_DRIVER;
    if (!f.driverIds.includes(ld)) return false;
  }
  // Broker facet — exact customerName.
  if (f.brokers.length > 0 && !f.brokers.includes(l.customerName ?? "")) return false;
  // State facet — origin OR destination state in the selected set.
  if (f.states.length > 0) {
    const o = stateOf(l.origin);
    const d = stateOf(l.destination);
    if (!(o && f.states.includes(o)) && !(d && f.states.includes(d))) return false;
  }
  // Date facet.
  if (!inDateWindow(l, f.dateField, f.dateWindow, new Date(now))) return false;
  if (f.needsReviewOnly && l.needsReview !== true) return false;
  return true;
}

/** Stable deep link used by the dashboard's review-queue card. */
export function needsReviewDispatchHref(): string {
  return dispatchQueueHref({ needsReviewOnly: true });
}

export function dispatchQueueHref(filters: Partial<DispatchFilters> = {}): string {
  return `/dispatch?view=all&mode=table&f=${encodeURIComponent(JSON.stringify({ ...EMPTY_FILTERS, ...filters }))}`;
}

/** Convenience: filter a whole list. */
export function applyDispatchFilters<T extends FilterableLoad>(
  loads: T[],
  f: DispatchFilters,
  now: number = Date.now()
): T[] {
  if (!hasActiveFilters(f)) return loads;
  return loads.filter((l) => passesDispatchFilters(l, f, now));
}

/**
 * Distinct broker names for the broker picker, sorted. Sourced from the Customer
 * directory (`extraNames`) UNION the names present on the loads — so the picker
 * lists every known broker, including ones with zero open loads (you can filter
 * to a broker before their first load lands), while still surfacing any legacy
 * load whose customerName isn't a Customer row yet. Empty `extraNames` (the
 * default) preserves the old load-only behavior, so callers that don't pass the
 * directory keep working. The predicate still matches on customerName, so a name
 * that exists only in the directory simply yields zero rows until a load uses it.
 */
export function brokerOptions(loads: FilterableLoad[], extraNames: string[] = []): string[] {
  const set = new Set<string>();
  for (const n of extraNames) { const t = n?.trim(); if (t) set.add(t); }
  for (const l of loads) { const n = l.customerName?.trim(); if (n) set.add(n); }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** Distinct origin/destination states present in the loads (for the lane picker). */
export function stateOptions(loads: FilterableLoad[]): string[] {
  const set = new Set<string>();
  for (const l of loads) {
    const o = stateOf(l.origin);
    const d = stateOf(l.destination);
    if (o) set.add(o);
    if (d) set.add(d);
  }
  return [...set].sort();
}
