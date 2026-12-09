import type { QueryClient } from "@tanstack/react-query";

/** Client-safe roots for summaries derived from Load, Trip, and compensation writes. */
export const revenueAnalyticsKey = ["analytics", "revenue"] as const;
export const pnlKeyRoot = ["pnl"] as const;
export const tripAnalyticsKeyRoot = ["trips", "analytics"] as const;
/** FLT-5 per-unit economics: a fold over Load (revenue, miles, pay), fuel and work orders. */
export const fleetEconomicsKeyRoot = ["fleet-economics"] as const;
/** Wave D IFTA worksheet: entered jurisdiction miles + the fuel ledger, per quarter. */
export const iftaKeyRoot = ["ifta"] as const;

/**
 * C-4: one operational write can feed three independently mounted summaries.
 * Keep their roots together so a mutation cannot refresh the row it edited
 * while leaving Dashboard, Reports, or the Trip command board stale.
 */
export async function invalidateOperationalAnalytics(
  queryClient: QueryClient
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: revenueAnalyticsKey }),
    queryClient.invalidateQueries({ queryKey: pnlKeyRoot }),
    queryClient.invalidateQueries({ queryKey: tripAnalyticsKeyRoot }),
    queryClient.invalidateQueries({ queryKey: fleetEconomicsKeyRoot }),
  ]);
}
