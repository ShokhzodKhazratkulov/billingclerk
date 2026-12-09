import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  listMobileOrganizations,
  mobileWorkspaceCacheScope,
  storedActiveMobileOrganization,
} from '@/lib/mobile-organizations';
import {
  asError,
  resolveOrganizationWorkspaceBoundary,
} from './app-context-contract';

/** Resolve the tenant key that must exist before any workspace query runs. */
export function useOrganizationWorkspace(input: {
  authenticatedUserId: string | null;
  hasAuthenticatedSession: boolean;
  demoEnabled: boolean;
}) {
  const query = useQuery({
    queryKey: ['mobile-organizations', input.authenticatedUserId],
    queryFn: () => {
      if (!input.authenticatedUserId) {
        throw new Error('Authentication is required.');
      }
      return listMobileOrganizations(input.authenticatedUserId);
    },
    enabled: !input.demoEnabled && input.authenticatedUserId !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const activeOrganizationId =
    query.data?.activeOrgId ??
    (query.isError
      ? storedActiveMobileOrganization(input.authenticatedUserId)
      : null);
  const boundary = useMemo(
    () =>
      resolveOrganizationWorkspaceBoundary({
        demoEnabled: input.demoEnabled,
        hasAuthenticatedSession: input.hasAuthenticatedSession,
        activeOrganizationId,
        queryPending: query.isPending,
        queryHasData: Boolean(query.data),
        queryError: asError(query.error),
      }),
    [
      activeOrganizationId,
      input.demoEnabled,
      input.hasAuthenticatedSession,
      query.data,
      query.error,
      query.isPending,
    ]
  );

  return {
    activeOrganizationId,
    boundary,
    query,
    workspaceCacheScope: mobileWorkspaceCacheScope(activeOrganizationId),
  };
}
