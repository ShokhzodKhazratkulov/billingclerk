/**
 * Billing FILTERS (P-BILLING.filters) — a pure filter layer over the loads array
 * on the Billing tab (billing-view.tsx), styled after lib/dispatch-filters.ts
 * (the gold-standard dispatch filter engine): pure predicate + parse/hasActive
 * helpers, AND across facets, OR within a facet. Composes WITH the existing
 * page-local search box (billing-view's filterLoads) — this module narrows by
 * invoice status / due-date window / broker / driver; the search box narrows by
 * customerName/loadNumber text, same two-stage composition dispatch uses for
 * its triage tab + field filters.
 *
 * Due-date math goes through dayNumberUTC (date-utils) — the SAME whole-day
 * authority the AR cron / DSO / dispatch date filters use — so "this week"/
 * "this month" here can never disagree with them.
 */
import { dayNumberUTC } from "./date-utils";
import { INVOICE_STATUSES } from "./invoice-status";
import { loadsInAgingBucket } from "./dashboard-metrics";
import { weekStartDayNumber, type WeekBucketableLoad } from "./billing-view-helpers";

/** A due-date preset, or a custom [from,to] day range over financials.dueDate.
 *  "any" = no date filter. */
export type DueDateWindow =
  | { kind: "any" }
  | { kind: "overdue31" }
  | { kind: "overdue" }      // due strictly before today AND not yet Paid
  | { kind: "thisWeek" }     // Mon–Sun containing today (UTC day math)
  | { kind: "thisMonth" }    // calendar month containing today (UTC)
  | { kind: "custom"; from: string | null; to: string | null }; // YYYY-MM-DD, inclusive

export interface BillingFilters {
  invoiceStatuses: string[]; // exact financials.invoiceStatus matches; empty = any
  brokers: string[];         // exact customerName matches; empty = any
  driverIds: string[];       // driverId match; "" sentinel = unassigned; empty = any
  dueDateWindow: DueDateWindow;
  deliveredNotBilled: boolean;
  /** Week-start day numbers (weekStartDayNumber's return value) to include;
   *  empty = any week. Replaces the old "Week" COLUMN — the table no longer
   *  renders a Week column, so this is now the ONLY way to narrow to a
   *  billing week. Matches an exact bucket key, never a range, so a selected
   *  week's rows are byte-identical to what the old Week-column grouping
   *  produced for that same bucket. */
  weeks: number[];
}

export const EMPTY_BILLING_FILTERS: BillingFilters = {
  invoiceStatuses: [],
  brokers: [],
  driverIds: [],
  dueDateWindow: { kind: "any" },
  deliveredNotBilled: false,
  weeks: [],
};

/** Sentinel driverId meaning "no driver assigned" — mirrors dispatch-filters'
 *  UNASSIGNED_DRIVER so the same "Unassigned" row concept works here too. */
export const UNASSIGNED_DRIVER = "";

/** The invoice-status options the facet offers, in display order — the exact
 *  server-contract strings. Aliased to the canonical INVOICE_STATUSES
 *  (invoice-status.ts) so the filter facet can never drift from the stored vocab;
 *  same 5 values, same order (the billing-filters test pins the literal). */
export const INVOICE_STATUS_OPTIONS = INVOICE_STATUSES;

/** Is the due-date window actually constraining anything? "any", or a custom
 *  range with no bounds picked yet, is a no-op — mirrors dispatch's
 *  dateWindowActive so a bar-in-progress custom pick never hides dateless rows
 *  or lights the Clear/pill affordance prematurely. */
function dueDateWindowActive(w: DueDateWindow): boolean {
  if (w.kind === "any") return false;
  if (w.kind === "custom") return !!w.from || !!w.to;
  return true;
}

const DUE_DATE_WINDOW_KINDS = ["any", "overdue", "overdue31", "thisWeek", "thisMonth", "custom"] as const;

/**
 * Parse a BillingFilters JSON string from an untrusted source (the URL query
 * param behind the deep-linkable filter state). Returns null on anything
 * malformed — a bad link falls back to EMPTY_BILLING_FILTERS, never a crash and
 * never a filter object with a shape the predicates don't expect. Mirrors
 * parseDispatchFilters exactly.
 */
export function parseBillingFilters(raw: string): BillingFilters | null {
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
  const invoiceStatuses = strArr(o.invoiceStatuses ?? []);
  const brokers = strArr(o.brokers ?? []);
  const driverIds = strArr(o.driverIds ?? []);
  if (!invoiceStatuses || !brokers || !driverIds) return null;
  const w = (o.dueDateWindow ?? { kind: "any" }) as Record<string, unknown>;
  if (typeof w !== "object" || w === null) return null;
  if (!DUE_DATE_WINDOW_KINDS.includes(w.kind as (typeof DUE_DATE_WINDOW_KINDS)[number])) return null;
  const dueDateWindow: DueDateWindow =
    w.kind === "custom"
      ? {
          kind: "custom",
          from: typeof w.from === "string" ? w.from : null,
          to: typeof w.to === "string" ? w.to : null,
        }
      : ({ kind: w.kind } as DueDateWindow);
  const weeksRaw = o.weeks ?? [];
  const weeks =
    Array.isArray(weeksRaw) && weeksRaw.every((n) => typeof n === "number" && Number.isFinite(n))
      ? (weeksRaw as number[])
      : null;
  if (!weeks) return null;
  return { invoiceStatuses, brokers, driverIds, dueDateWindow, deliveredNotBilled: o.deliveredNotBilled === true, weeks };
}

/** Are any filters active? Drives the "Clear" affordance + the active-pill row. */
export function hasActiveBillingFilters(f: BillingFilters): boolean {
  return (
    f.invoiceStatuses.length > 0 ||
    f.brokers.length > 0 ||
    f.driverIds.length > 0 ||
    dueDateWindowActive(f.dueDateWindow) ||
    f.deliveredNotBilled ||
    f.weeks.length > 0
  );
}

/** The number of active filter facets (for a count badge). */
export function activeBillingFilterCount(f: BillingFilters): number {
  return (
    (f.invoiceStatuses.length > 0 ? 1 : 0) +
    (f.brokers.length > 0 ? 1 : 0) +
    (f.driverIds.length > 0 ? 1 : 0) +
    (dueDateWindowActive(f.dueDateWindow) ? 1 : 0) +
    (f.deliveredNotBilled ? 1 : 0) +
    (f.weeks.length > 0 ? 1 : 0)
  );
}

/** A minimal load shape these filters read (a subset of the app's Load).
 *  Extends WeekBucketableLoad so the Week facet can call the SAME
 *  weekStartDayNumber authority the (now-removed) Week column used — no
 *  reimplemented bucketing. */
export interface FilterableBillingLoad extends WeekBucketableLoad {
  status?: string | null;
  paymentMethod?: string | null;
  customerName?: string | null;
  driverId?: string | null;
  financials?: {
    invoiceStatus?: string | null;
    dueDate?: string | null;
  } | null;
}

/** ISO Mon–Sun week bounds (as UTC day-numbers) for the week containing `todayDay`. */
function weekBounds(todayDay: number, now: Date): { from: number; to: number } {
  // getUTCDay: 0=Sun..6=Sat. ISO week starts Monday → offset so Mon=0.
  const dow = (now.getUTCDay() + 6) % 7;
  const from = todayDay - dow;
  return { from, to: from + 6 };
}

/** UTC calendar-month bounds (as UTC day-numbers) for the month containing `now`. */
function monthBounds(now: Date): { from: number; to: number } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const from = dayNumberUTC(new Date(Date.UTC(y, m, 1)));
  const to = dayNumberUTC(new Date(Date.UTC(y, m + 1, 0))); // day 0 of next month = last day of this month
  return { from, to };
}

/** Does a load's dueDate fall inside the window? A load with no dueDate is
 *  EXCLUDED by any active window (it has no position on the calendar) — same
 *  rule dispatch's inDateWindow applies. */
function inDueDateWindow(l: FilterableBillingLoad, w: DueDateWindow, now: Date): boolean {
  if (w.kind === "any") return true;
  if (w.kind === "overdue31") return loadsInAgingBucket([l], "overdue", now.getTime()).length === 1;
  // An empty custom range (no bounds picked yet) is a no-op, not a filter —
  // mirrors dispatch's inDateWindow: return true BEFORE the null-date exclusion.
  if (w.kind === "custom" && !w.from && !w.to) return true;
  const raw = l.financials?.dueDate;
  if (!raw) return false;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return false;
  const day = dayNumberUTC(d);
  const today = dayNumberUTC(now);
  switch (w.kind) {
    case "overdue":
      // Past due AND not yet Paid (a paid invoice isn't "overdue" regardless of
      // how late the due date sits) — mirrors dispatch's Delivered/Cancelled
      // exclusion on its own "overdue" kind.
      return day < today && l.financials?.invoiceStatus !== "Paid";
    case "thisWeek": {
      const { from, to } = weekBounds(today, now);
      return day >= from && day <= to;
    }
    case "thisMonth": {
      const { from, to } = monthBounds(now);
      return day >= from && day <= to;
    }
    case "custom": {
      const from = w.from ? dayNumberUTC(new Date(w.from)) : -Infinity;
      const to = w.to ? dayNumberUTC(new Date(w.to)) : Infinity;
      return day >= from && day <= to;
    }
  }
}

/**
 * The single predicate every filtered billing surface reads. AND across facets
 * (a load must pass status AND broker AND driver AND due-date), OR within a
 * facet (any of the selected statuses).
 */
export function passesBillingFilters(
  l: FilterableBillingLoad,
  f: BillingFilters,
  now: number = Date.now()
): boolean {
  // Invoice-status facet — exact financials.invoiceStatus, defaulting to
  // "Pending" for a load with no financials row yet (billing-view's own
  // accessor/select both treat a missing status as "Pending").
  if (f.invoiceStatuses.length > 0) {
    const status = l.financials?.invoiceStatus ?? "Pending";
    if (!f.invoiceStatuses.includes(status)) return false;
  }
  // Broker facet — exact customerName.
  if (f.brokers.length > 0 && !f.brokers.includes(l.customerName ?? "")) return false;
  // Driver facet — "" sentinel matches an unassigned load; a real id matches
  // that id. Mirrors dispatch-filters' driver facet.
  if (f.driverIds.length > 0) {
    const ld = l.driverId || UNASSIGNED_DRIVER;
    if (!f.driverIds.includes(ld)) return false;
  }
  // Due-date facet.
  if (!inDueDateWindow(l, f.dueDateWindow, new Date(now))) return false;
  if (
    f.deliveredNotBilled &&
    !(l.status === "Delivered" && (l.financials?.invoiceStatus ?? "Pending") === "Pending")
  ) return false;
  // Week facet — exact bucket match via the single weekStartDayNumber
  // authority (billing-view-helpers.ts), never a reimplemented range.
  if (f.weeks.length > 0 && !f.weeks.includes(weekStartDayNumber(l))) return false;
  return true;
}

/** Convenience: filter a whole list. */
export function applyBillingFilters<T extends FilterableBillingLoad>(
  loads: T[],
  f: BillingFilters,
  now: number = Date.now()
): T[] {
  if (!hasActiveBillingFilters(f)) return loads;
  return loads.filter((l) => passesBillingFilters(l, f, now));
}

/** Distinct broker names for the broker picker, sorted — mirrors
 *  dispatch-filters' brokerOptions (load names UNION an optional directory). */
export function billingBrokerOptions(loads: FilterableBillingLoad[], extraNames: string[] = []): string[] {
  const set = new Set<string>();
  for (const n of extraNames) { const t = n?.trim(); if (t) set.add(t); }
  for (const l of loads) { const n = l.customerName?.trim(); if (n) set.add(n); }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** Distinct week-start day numbers present in `loads`, newest first (matching
 *  the table's default pickup-DESC sort) — the Week facet's option list.
 *  Replaces the old Week COLUMN's implicit row-order grouping; this is the
 *  filter-bar's enumeration of "which weeks exist in the current data",
 *  bucketed via the single weekStartDayNumber authority. */
export function billingWeekOptions(loads: FilterableBillingLoad[]): number[] {
  const set = new Set<number>();
  for (const l of loads) set.add(weekStartDayNumber(l));
  return [...set].sort((a, b) => b - a);
}
