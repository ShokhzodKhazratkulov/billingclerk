/**
 * Pure billing-view helpers (week bucketing / page-local search / unpaid total)
 * — lifted out of components/billing-view.tsx into their own zero-React module
 * so components/billing-columns.tsx (the extracted column defs) can import
 * weekStartDayNumber/weekLabel without creating a billing-view.tsx ⇄
 * billing-columns.tsx circular import. billing-view.tsx re-exports these names
 * unchanged so the existing lib/billing-view.test.ts (which imports from
 * "@/components/billing-view") keeps passing untouched.
 *
 * No React, no component state — see lib/billing-view.test.ts for the
 * behavioral spec these implement (week bucketing keys on the UTC week-start
 * day NUMBER; weekLabel is UTC-pinned; search matches customerName/loadNumber
 * case-insensitively; the unpaid total sums grossRate in integer CENTS and
 * excludes Paid loads).
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import type { Load } from "./hooks/use-loads";
import { dayNumberUTC, formatDateUTC } from "./date-utils";
import { invoiceArForLoad, invoiceOwnerRows, isOpenInvoiceAr } from "./invoice-ar";

/** The minimal shape weekStartDayNumber reads — a structural subset of `Load`
 *  so non-component callers (lib/billing-filters.ts's Week facet) can bucket a
 *  load into a week without importing the full `Load` type (and its `./hooks/
 *  use-loads` module) into a pure predicate file. `Load` satisfies this shape
 *  structurally, so every existing call site (billing-columns.tsx,
 *  billing-view.tsx) keeps working unchanged. */
export interface WeekBucketableLoad {
  pickupDate?: string | null;
  dispatchDate?: string | null;
  createdAt: string;
}

/** UTC week-start day number (Sun-anchored) for the load's effective date.
 *  Falls back pickupDate → dispatchDate → createdAt, exactly as the old
 *  groupByWeek did, so the "Week" column/filter buckets a load into the same
 *  bucket the stacked tables used to. Returned as a NUMBER so the column sorts
 *  numerically (a locale-string key sorts lexically and scrambles year/month
 *  boundaries) and the Week filter can key its options on it directly — this is
 *  the SINGLE bucketing authority; the Week facet in billing-filters.ts calls
 *  this, it never reimplements the fallback/rounding. */
export function weekStartDayNumber(load: WeekBucketableLoad): number {
  const date = load.pickupDate || load.dispatchDate || load.createdAt;
  let d = new Date(date);
  if (isNaN(d.getTime())) d = new Date(load.createdAt);
  return dayNumberUTC(d) - d.getUTCDay();
}

/** Human label for a week-start day number, e.g. "Jun 22, 2026 - Jun 28, 2026".
 *  formatDateUTC is the display authority (UTC-pinned) — no local drift. */
export function weekLabel(weekStart: number): string {
  const fmt = (dayNum: number) => formatDateUTC(new Date(dayNum * 86_400_000));
  return `${fmt(weekStart)} - ${fmt(weekStart + 6)}`;
}

/** Filter loads by the page-local search (customerName / loadNumber). Pure so
 *  the memo below and the unit test share ONE definition of "what matches". */
export function filterLoads(loads: Load[], query: string): Load[] {
  if (!query) return loads;
  const q = query.toLowerCase();
  return loads.filter(
    (l) =>
      (l.customerName ?? "").toLowerCase().includes(q) ||
      (l.loadNumber ?? "").toLowerCase().includes(q) ||
      (l.order?.externalOrderId ?? "").toLowerCase().includes(q)
  );
}

/** OWNER RULE (locked): a COD load is collected as cash at delivery and never
 *  sits on the AR book — no due date, never dunned, never aged, and now
 *  excluded from the Billing table's row set entirely (was: shown with a "COD"
 *  badge). This is the SINGLE authority for "is this load excluded from the
 *  Billing table" — billing-view.tsx's row set, unpaidTotalCents, and the Loads
 *  count tile all read the same predicate so none of them can silently drift.
 *  Display-only server enforcement is unchanged (createInvoice already rejects
 *  COD server-side, C-2) — this is purely which rows the Billing screen shows.
 *  Dispatch is untouched: COD loads remain fully visible there. */
export function excludeCod(loads: Load[]): Load[] {
  return loads.filter((l) => !isDriverCollectionMethod(l.paymentMethod));
}

/** The broker receivable still open for a load, in integer cents. Legacy rows
 *  with no measured caches retain face-value behavior; ledger-backed rows use
 *  the canonical gross - cash - write-off projection. */
export const receivableBalanceCents = invoiceArForLoad;

/** The same invoice-owner balance used by dashboard, drills and snapshots. */
export function unpaidTotalCents(loads: Load[]): number {
  return invoiceOwnerRows(loads).filter(isOpenInvoiceAr)
    .reduce((sum, load) => sum + invoiceArForLoad(load), 0);
}
