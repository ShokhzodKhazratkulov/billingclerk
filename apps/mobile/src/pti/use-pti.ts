import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cachedApiRequest } from '@/offline/snapshot';
import { useApp } from '@/providers/app-provider';
import {
  ptiHistoryResponseSchema,
  ptiTodayResponseSchema,
} from './pti-schemas';
import { demoPtiHistory, demoPtiToday } from './pti-demo-fixtures';

/**
 * React Query glue for the PTI screens. Kept out of `pti-repository.ts`
 * (which has no React import at all, by design — it must stay usable from
 * the sync loop and from plain vitest tests with no renderer).
 */

export function ptiTodayQueryKey(profileId: string, organizationId: string) {
  return ['pti-today', profileId, organizationId] as const;
}

export function ptiHistoryQueryKey(profileId: string, organizationId: string) {
  return ['pti-history', profileId, organizationId] as const;
}

export function usePtiToday() {
  const { isDemo, profile } = useApp();
  const enabled = isDemo || profile.id !== 'signed-out';
  return useQuery({
    queryKey: ptiTodayQueryKey(profile.id, profile.organizationId),
    queryFn: () => {
      if (isDemo) {
        return Promise.resolve({ data: demoPtiToday(), fromCache: false, cachedAt: null });
      }
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      return cachedApiRequest(
        `${profile.id}:${profile.organizationId}:pti-today:${timeZone}`,
        `/api/mobile/v1/pti/today?timeZone=${encodeURIComponent(timeZone)}`,
        ptiTodayResponseSchema
      );
    },
    enabled,
  });
}

export function usePtiHistory(days = 30, includeArchived = false) {
  const { isDemo, profile } = useApp();
  const enabled = isDemo || profile.id !== 'signed-out';
  return useQuery({
    queryKey: [...ptiHistoryQueryKey(profile.id, profile.organizationId), days, includeArchived],
    queryFn: () =>
      isDemo
        ? Promise.resolve({
            data: {
              ok: true as const,
              // M-40 (task 7): see `demoPtiHistory` — this used to be a
              // hardcoded `[]`, which made "View inspection history" a dead
              // end on the PTI success screen in demo.
              inspections: demoPtiHistory(),
              truncated: false,
            },
            fromCache: false,
            cachedAt: null,
          })
        : cachedApiRequest(
        `${profile.id}:${profile.organizationId}:pti-history:${days}:${includeArchived}`,
        `/api/mobile/v1/pti?days=${days}&includeArchived=${includeArchived}`,
        ptiHistoryResponseSchema
          ),
    enabled,
  });
}

/** Invalidates every PTI query for the signed-in driver — call after a
 *  submission actually reaches the server (C-4: the banner must flip from a
 *  real sync outcome, never from the local "I tapped submit" optimism). */
export function useInvalidatePti() {
  const queryClient = useQueryClient();
  const { profile } = useApp();
  return useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: ptiTodayQueryKey(profile.id, profile.organizationId),
        }),
        queryClient.invalidateQueries({
          queryKey: ptiHistoryQueryKey(profile.id, profile.organizationId),
        }),
      ]),
    [profile.id, profile.organizationId, queryClient]
  );
}
