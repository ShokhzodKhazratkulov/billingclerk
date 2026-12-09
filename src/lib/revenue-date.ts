/**
 * The app-wide REVENUE-DATE rule, in ONE place.
 *
 * "The date money was earned" = the load's actual deliveryDate, falling back to
 * createdAt ONLY when deliveryDate is null. This is the anchor used by:
 *   - the dashboard revenue-trend chart (api/analytics/revenue)
 *   - settlement windowing (settlement.ts:97,119-125)
 *   - the true-net-P&L revenue summary (src/lib/revenue-summary.ts)
 *   - report-builder month aggregation (src/lib/report-aggregate.ts — expressed
 *     as the equivalent SQL COALESCE there, kept in lockstep by this comment)
 *
 * Extracted so the JS callers share ONE function and can never drift (the chart
 * and the P&L card summing revenue by two different rules would silently
 * disagree). PURE, zero imports — safe for any bundle.
 */

/**
 * Effective revenue date for a load: deliveryDate when present, else createdAt.
 * createdAt is non-null on every Load (schema default now()), so the return is
 * always a Date.
 */
export function effectiveRevenueDate(
  deliveryDate: Date | null | undefined,
  createdAt: Date
): Date {
  return deliveryDate ?? createdAt;
}

/** A booking or planned delivery date is not earned transport revenue. */
export function isEarnedLoad(load: { status?: string | null }): boolean {
  return load.status === "Delivered";
}
