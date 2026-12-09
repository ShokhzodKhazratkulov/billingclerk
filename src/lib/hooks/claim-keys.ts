import type { QueryClient } from "@tanstack/react-query";
import { accidentsKeyRoot } from "./accident-key-root";
import { loadsKey } from "./load-keys";
import { inspectionKeyRoot } from "./use-inspections";

/**
 * ZERO-server-import TanStack keys for the claims family (spec §0.6/§4.1).
 *
 * `invalidateClaimCaches` covers exactly: the claims family; the loads list
 * (the load drawer's claim chip reads `GET /api/claims?loadId=` but the
 * dispatch table's load rows carry claim-adjacent state), and the
 * inspection family (the evidence section reads the inspection VM and the
 * void route's answer changes once a claim cites it), plus the accident
 * family (Claim.accidentId/status changes the register's live claim count and
 * open detail list). It deliberately does NOT touch `settlementsKey`: nothing
 * this tree writes changes a settlement,
 * and adding it would be a lie the C-4 test would then enshrine.
 * `claim-invalidation.test.ts` asserts the exact set.
 */
export const claimsKeyRoot = ["claims"] as const;
export const claimKey = (id: string) => [...claimsKeyRoot, "detail", id] as const;

export interface ClaimListFilters {
  status?: string | null;
  claimType?: string | null;
  loadId?: string | null;
  vehicleId?: string | null;
  driverId?: string | null;
  customerId?: string | null;
  accidentId?: string | null;
  q?: string | null;
}

export const claimListKey = (filters: ClaimListFilters) =>
  [
    ...claimsKeyRoot,
    "list",
    filters.status ?? null,
    filters.claimType ?? null,
    filters.loadId ?? null,
    filters.vehicleId ?? null,
    filters.driverId ?? null,
    filters.customerId ?? null,
    filters.accidentId ?? null,
    filters.q ?? null,
  ] as const;

/** Every affected key family after a claim mutation (C-4). */
export function invalidateClaimCaches(
  qc: Pick<QueryClient, "invalidateQueries">,
  options: { accidentRootAlreadyInvalidated?: boolean } = {}
): Promise<void> {
  const invalidations = [
    qc.invalidateQueries({ queryKey: claimsKeyRoot }),
    qc.invalidateQueries({ queryKey: loadsKey }),
    qc.invalidateQueries({ queryKey: inspectionKeyRoot }),
  ];
  if (!options.accidentRootAlreadyInvalidated) {
    invalidations.push(
      qc.invalidateQueries({ queryKey: accidentsKeyRoot })
    );
  }
  return Promise.all(invalidations).then(() => undefined);
}
