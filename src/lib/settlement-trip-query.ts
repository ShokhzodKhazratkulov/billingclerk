import type { Prisma } from "@prisma/client";

/**
 * Client-safe Trip ownership query fragments. This module must stay free of
 * server-only imports because settlement.ts is shared with statement UI code.
 */
export const SETTLEMENT_TRIP_OWNERSHIP_STATUSES = [
  "Released",
  "InProgress",
  "AllDelivered",
  "Completed",
] as const;

/**
 * Positive-form direct-pool exclusion. `none` preserves ordinary loads with
 * ZERO TripLoad rows; a nullable `{ not: ... }` relation predicate would drop
 * exactly those rows under SQL three-valued logic (C-1).
 */
export function directLoadTripExclusion(enabled: boolean): Prisma.LoadWhereInput {
  if (!enabled) return {};
  return {
    tripLoads: {
      none: {
        removedAt: null,
        trip: { status: { in: [...SETTLEMENT_TRIP_OWNERSHIP_STATUSES] } },
      },
    },
  };
}
