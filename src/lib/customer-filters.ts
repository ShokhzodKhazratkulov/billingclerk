/**
 * Customers/AR FILTERS (P-BILLING.filters) — a pure filter layer over the
 * CustomerAR rows on the Customers/AR tab (customers-section.tsx), styled after
 * lib/dispatch-filters.ts. Currently ONE facet: Aging bucket (which of the
 * broker's OPEN-AR aging buckets carries a nonzero balance). Composes WITH the
 * existing `?cq=` broker-name search — this module narrows by aging bucket, the
 * search box narrows by name/contact text.
 *
 * BUCKET CHOICE: the server (lib/customer.ts BrokerAging) buckets open AR as
 * current (0-30 / not yet due) / d31_60 / d61_90 / d90plus — the SAME boundaries
 * the org-wide dashboard aging + DSO use. This facet reuses those exact buckets
 * (rather than inventing a different "Current/1-30/31-60/61+" scheme) so a
 * broker filtered here can never disagree with the Aging COLUMN's own tooltip
 * breakdown or the dashboard's aging totals — one aging authority, one bucket
 * boundary set, everywhere.
 */

/** The 4 aging buckets a broker's OPEN AR can sit in — mirrors BrokerAging's
 *  own field names exactly (no re-labeling drift). */
export type AgingBucket = "current" | "d31_60" | "d61_90" | "d90plus";

export const AGING_BUCKET_OPTIONS: ReadonlyArray<{ value: AgingBucket; label: string }> = [
  { value: "current", label: "Current (0-30)" },
  { value: "d31_60", label: "31-60 days" },
  { value: "d61_90", label: "61-90 days" },
  { value: "d90plus", label: "90+ days" },
];

export interface CustomerFilters {
  agingBuckets: AgingBucket[]; // empty = any
}

export const EMPTY_CUSTOMER_FILTERS: CustomerFilters = { agingBuckets: [] };

const AGING_BUCKET_VALUES: readonly AgingBucket[] = ["current", "d31_60", "d61_90", "d90plus"];

/** Parse a CustomerFilters JSON string from an untrusted source (the URL query
 *  param). Returns null on anything malformed — mirrors parseDispatchFilters. */
export function parseCustomerFilters(raw: string): CustomerFilters | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const arr = o.agingBuckets;
  if (arr === undefined) return { agingBuckets: [] };
  if (!Array.isArray(arr)) return null;
  if (!arr.every((s) => typeof s === "string" && AGING_BUCKET_VALUES.includes(s as AgingBucket))) return null;
  return { agingBuckets: arr as AgingBucket[] };
}

/** Are any filters active? Drives the Clear affordance + active-pill row. */
export function hasActiveCustomerFilters(f: CustomerFilters): boolean {
  return f.agingBuckets.length > 0;
}

/** A minimal broker-AR shape this filter reads (a subset of CustomerAR). */
export interface FilterableCustomerAR {
  aging: { current: number; d31_60: number; d61_90: number; d90plus: number };
}

/** Passes when ANY selected bucket carries a nonzero open-AR balance for this
 *  broker (OR within the facet — a broker straddling multiple buckets matches
 *  on any one selected). Empty selection = every broker passes. */
export function passesCustomerFilters(c: FilterableCustomerAR, f: CustomerFilters): boolean {
  if (f.agingBuckets.length === 0) return true;
  return f.agingBuckets.some((b) => c.aging[b] > 0);
}

/** Convenience: filter a whole list. */
export function applyCustomerFilters<T extends FilterableCustomerAR>(rows: T[], f: CustomerFilters): T[] {
  if (!hasActiveCustomerFilters(f)) return rows;
  return rows.filter((c) => passesCustomerFilters(c, f));
}

/**
 * URL codec for the aging-bucket selection: `?caging=d31_60,d90plus` — a bare
 * comma-joined list, NOT a JSON blob. customers-section.tsx already manages its
 * own URL state as simple string keys (`?cq=` for the broker search), and this
 * is a single facet with a single value TYPE (a closed enum), unlike dispatch's
 * four-facet ?f= JSON — a comma list keeps the URL human-readable
 * (`?caging=d90plus` reads at a glance) and needs no JSON.parse/stringify
 * machinery for one string array. Encodes to null (param omitted) when empty.
 */
export const agingBucketsCodec = {
  encode: (buckets: AgingBucket[]): string | null => (buckets.length ? buckets.join(",") : null),
  decode: (raw: string): AgingBucket[] | null => {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    if (!parts.every((p) => AGING_BUCKET_VALUES.includes(p as AgingBucket))) return null;
    // De-dupe while preserving first-seen order — a hand-edited URL with a
    // repeated bucket shouldn't double-count in the active-filter pill row.
    return [...new Set(parts)] as AgingBucket[];
  },
};
