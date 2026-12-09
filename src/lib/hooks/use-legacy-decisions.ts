"use client";

/**
 * Client data layer for R13's "Prior decisions (legacy)" card section.
 *
 * C-8: every import here is either a browser-safe library
 * (`@tanstack/react-query`), this repo's fetch helper, or the ZERO-server-import
 * contract module `@/lib/inbox/legacy-decision-types`. Nothing here reaches
 * `@/lib/inbox/archive-reader`, `with-org`, `db` or `pg`.
 *
 * `enabled` defaults to `false`: the card only fetches once the operator
 * expands the disclosure, so a page of 25 cards does not fire 25 archive
 * lookups nobody asked for.
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
import {
  legacyDecisionsSearchParams,
  type LegacyDecisionsResponse,
} from "@/lib/inbox/legacy-decision-types";

export const legacyDecisionsKey = (entityType: string, entityId: string) =>
  ["inbox", "legacy-decisions", entityType, entityId] as const;

export function useLegacyDecisions(entityType: string, entityId: string, enabled: boolean) {
  return useQuery<LegacyDecisionsResponse>({
    queryKey: legacyDecisionsKey(entityType, entityId),
    queryFn: () =>
      requestJson<LegacyDecisionsResponse>(
        `/api/inbox/legacy-decisions?${legacyDecisionsSearchParams(entityType, entityId)}`
      ),
    enabled,
    // The archive is frozen (write-revoked at R11) — its contents cannot change
    // under an open tab, so there is nothing to poll or ever mark stale.
    staleTime: Infinity,
  });
}
