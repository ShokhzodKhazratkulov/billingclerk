import type { QueryClient, QueryKey } from "@tanstack/react-query";
import {
  pnlKeyRoot,
  revenueAnalyticsKey,
} from "./operational-analytics-keys";

export const tripsKey = ["trips"] as const;
export const tripKeyRoot = ["trip"] as const;
export const tripRouteKeyRoot = ["trip-route"] as const;
export const unplannedFreightKey = ["trips", "unplanned"] as const;
export const tripBuilderCandidatesKey = ["trips", "builder-candidates"] as const;
export const tripScenarioPreviewKey = ["trips", "scenario-preview"] as const;
export const tripScenarioRouteKey = ["trips", "scenario-route"] as const;
export const tripAssignmentRecommendationsKeyRoot = ["trip-assignment-recommendations"] as const;
export const tripOpportunitiesKeyRoot = ["trip-opportunities"] as const;
export const tripOpportunityWatchKeyRoot = ["trip-opportunity-watch"] as const;
export const tripOpportunityAlertsKeyRoot = ["trip-opportunity-alerts"] as const;
export const tripReportKeyRoot = ["trip-report"] as const;
export const tripPlanningCandidatesKeyRoot = ["trip-planning-candidates"] as const;

export const tripKey = (id: string) => [...tripKeyRoot, id] as const;
/**
 * Nested UNDER `tripKey` on purpose: `invalidateTripCaches` already invalidates
 * the `tripKeyRoot` prefix, so every Trip write (complete, assign, load change,
 * pay confirm/void) refreshes the driver-pay read without a second fan-out
 * entry to forget (defect class C-4).
 */
export const tripCompensationKey = (id: string) =>
  [...tripKeyRoot, id, "compensation"] as const;
/**
 * The org-wide Trip pay policy list (GET /api/trips/compensation-policies).
 * Nested under `tripKeyRoot` for the SAME reason `tripCompensationKey` is: a
 * policy revision changes what every completed Trip's preview calculates, and
 * `invalidateTripCaches` already invalidates the `["trip"]` prefix — so the
 * policy list refreshes with the Trips it governs, with no extra fan-out entry
 * to forget (defect class C-4). The segment is a literal, not a Trip id.
 */
export const tripCompensationPoliciesKey = [
  ...tripKeyRoot,
  "compensation-policies",
] as const;
export const tripRouteKey = (
  id: string,
  version: number,
  sourceFingerprint: string
) => [...tripRouteKeyRoot, id, version, sourceFingerprint] as const;
export const tripStopReorderMutationKey = (id: string) =>
  ["trip-write", id, "reorder"] as const;
export const tripReportKey = (id: string) => [...tripReportKeyRoot, id] as const;

/**
 * Cancel an obsolete paid provider read and mark it stale without refetching
 * the old authority. A new version/fingerprint key or an explicit Retry is the
 * only contract allowed to spend again.
 */
export async function invalidatePaidTripQuery(
  queryClient: QueryClient,
  queryKey: QueryKey
): Promise<void> {
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
}

/** Version-bound reads must never refetch the obsolete key during a write.
 * The refreshed Trip authority will mount the new versioned key instead. */
async function invalidateVersionBoundTripQuery(
  queryClient: QueryClient,
  queryKey: QueryKey
): Promise<void> {
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
}

/** C-4: one Trip write refreshes every ownership/resource consumer.
 * Phase 3 is deliberately read-only; every Phase 4 mutation hook must call
 * this helper in onSuccess rather than assembling its own partial key list. */
export async function invalidateTripCaches(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: tripsKey }),
    queryClient.invalidateQueries({ queryKey: tripKeyRoot }),
    invalidatePaidTripQuery(queryClient, tripRouteKeyRoot),
    queryClient.invalidateQueries({ queryKey: unplannedFreightKey }),
    queryClient.invalidateQueries({ queryKey: tripBuilderCandidatesKey }),
    queryClient.invalidateQueries({ queryKey: tripScenarioPreviewKey }),
    invalidatePaidTripQuery(queryClient, tripScenarioRouteKey),
    invalidateVersionBoundTripQuery(queryClient, tripAssignmentRecommendationsKeyRoot),
    invalidatePaidTripQuery(queryClient, tripOpportunitiesKeyRoot),
    queryClient.invalidateQueries({ queryKey: tripOpportunityWatchKeyRoot }),
    queryClient.invalidateQueries({ queryKey: tripOpportunityAlertsKeyRoot }),
    queryClient.invalidateQueries({ queryKey: tripReportKeyRoot }),
    queryClient.invalidateQueries({ queryKey: tripPlanningCandidatesKeyRoot }),
    queryClient.invalidateQueries({ queryKey: ["fleet"] }),
    queryClient.invalidateQueries({ queryKey: ["loads"] }),
    queryClient.invalidateQueries({ queryKey: ["drivers"] }),
    queryClient.invalidateQueries({ queryKey: ["loadboard-roster"] }),
    queryClient.invalidateQueries({ queryKey: revenueAnalyticsKey }),
    queryClient.invalidateQueries({ queryKey: pnlKeyRoot }),
  ]);
}
