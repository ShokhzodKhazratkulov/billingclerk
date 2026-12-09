import type { QueryClient } from "@tanstack/react-query";
import { complianceDocsKeyRoot, complianceVersionsKeyRoot } from "./use-compliance-docs";
import { invalidateClaimCaches } from "./claim-keys";
import { accidentsKeyRoot } from "./accident-key-root";

export { accidentsKeyRoot } from "./accident-key-root";

export interface AccidentListFilters {
  driverId?: string | null;
  truckId?: string | null;
  loadId?: string | null;
  tripId?: string | null;
  from?: string | null;
  to?: string | null;
  recordable?: boolean | null;
  includeArchived?: boolean;
  cursor?: string | null;
  take?: number;
}

export const accidentKey = (id: string) => [...accidentsKeyRoot, "detail", id] as const;
export const accidentListKey = (filters: AccidentListFilters) =>
  [...accidentsKeyRoot, "list", filters] as const;

/**
 * Every accident write refreshes every list/detail under the root. Seeding
 * also writes Claim rows, while a police-report attachment writes the hidden
 * compliance slot and its version history. The ordered list is pinned by
 * accident-invalidation.test.ts (C-4).
 */
export function invalidateAccidentCaches(
  qc: Pick<QueryClient, "invalidateQueries">,
  effects: { seeded?: boolean; policeReport?: boolean } = {}
): Promise<void> {
  const invalidations: Array<Promise<unknown>> = [
    qc.invalidateQueries({ queryKey: accidentsKeyRoot }),
  ];
  if (effects.seeded) {
    invalidations.push(
      invalidateClaimCaches(qc, { accidentRootAlreadyInvalidated: true })
    );
  }
  if (effects.policeReport) {
    invalidations.push(
      qc.invalidateQueries({ queryKey: complianceDocsKeyRoot }),
      qc.invalidateQueries({ queryKey: complianceVersionsKeyRoot })
    );
  }
  return Promise.all(invalidations).then(() => undefined);
}
