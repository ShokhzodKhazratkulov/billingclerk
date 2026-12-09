/**
 * ZERO-import root for every accident register query.
 *
 * This tiny module is intentional: claim mutations invalidate this root, while
 * accident seeding delegates to `invalidateClaimCaches`. Keeping the shared
 * root here makes that dependency one-way instead of an accident-keys ↔
 * claim-keys module cycle (C-4/C-8).
 */
export const accidentsKeyRoot = ["accidents"] as const;
