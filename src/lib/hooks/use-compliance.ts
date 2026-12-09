"use client";

import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { ExpiringDocumentsResult, ExpiringScope } from "@/lib/compliance-shared";

export const complianceExpiringKeyRoot = ["compliance", "expiring"] as const;

export function complianceExpiringKey(days: number, includeInactive: boolean, scope: ExpiringScope = "window") {
  return [...complianceExpiringKeyRoot, days, includeInactive, scope] as const;
}

export function complianceExpiringUrl(
  days: number,
  includeInactive: boolean,
  scope: ExpiringScope = "window"
): string {
  const params = new URLSearchParams({ days: String(days) });
  if (includeInactive) params.set("includeInactive", "1");
  if (scope !== "window") params.set("scope", scope);
  return `/api/compliance/expiring?${params.toString()}`;
}

export function useExpiringDocuments(
  days: number,
  includeInactive: boolean,
  scope: ExpiringScope = "window"
) {
  return useQuery<ExpiringDocumentsResult>({
    queryKey: complianceExpiringKey(days, includeInactive, scope),
    queryFn: () =>
      requestJson<ExpiringDocumentsResult>(complianceExpiringUrl(days, includeInactive, scope)),
    // The nav badge mounts this on EVERY route (useNavBadges) and the dashboard
    // card shares the same key. Like useAgentActions' badge+page double-fetch
    // guard, an explicit staleTime keeps shell navigation from re-firing the
    // org-wide query on each route change.
    staleTime: 60_000,
  });
}
