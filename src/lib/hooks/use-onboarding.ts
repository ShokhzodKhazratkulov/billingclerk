"use client";

/**
 * Onboarding checklist status (Phase 7 #3). One aggregate GET so the dashboard
 * fires a single request for all five step booleans + the dismissed flag, and a
 * dismiss mutation (admin-gated server-side). Mirrors use-me: requestJson turns
 * a 401 into the /login redirect, and a generous staleTime keeps this off the
 * refetch-on-every-render path (onboarding state changes rarely).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";

/** GET /api/onboarding response (src/app/api/onboarding/route.ts). */
export interface OnboardingStatus {
  steps: {
    team: boolean;
    driver: boolean;
    broker: boolean;
    load: boolean;
    qbo: boolean;
  };
  dismissed: boolean;
  complete: boolean;
}

export type OnboardingStep = keyof OnboardingStatus["steps"];

export const onboardingKey = ["onboarding"] as const;

export function useOnboarding() {
  return useQuery<OnboardingStatus>({
    queryKey: onboardingKey,
    queryFn: () => requestJson<OnboardingStatus>("/api/onboarding"),
    // staleTime 0 so the dashboard REFETCHES on every mount. Completing a step
    // from its CTA means leaving the dashboard (→ /drivers, /customers…) and
    // coming back — the return remount must re-read the status or the box won't
    // tick. The create-load / create-driver mutations also invalidate this key
    // for the same-mount case; this covers the raw-fetch paths (contact book)
    // that don't. It's a 5-boolean payload — cheap to refetch on nav.
    staleTime: 0,
  });
}

export function useDismissOnboarding() {
  const qc = useQueryClient();
  return useMutation<{ ok: boolean; dismissed: boolean }, Error, boolean>({
    mutationFn: (dismissed) =>
      requestJson<{ ok: boolean; dismissed: boolean }>("/api/onboarding", {
        method: "PUT",
        body: JSON.stringify({ dismissed }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: onboardingKey });
    },
  });
}
