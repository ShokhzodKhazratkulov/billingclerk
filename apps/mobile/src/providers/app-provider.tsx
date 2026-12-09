import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext, useCallback, useContext, useMemo, useRef, useState,
  type PropsWithChildren,
} from 'react';
import type { MobileDirectWorkLoad, MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import {
  MOBILE_AUTH_CALLBACK_PATH,
  MOBILE_AUTH_PROVIDER,
} from '@/lib/auth-contract';
import { mobileRuntimeModes } from '@/lib/runtime-modes';
import { authClient } from '@/lib/auth-client';
import { resolveAuthSessionState } from '@/lib/auth-session';
import { apiRequestWithDeadline } from '@/lib/api';
import {
  resumeMobileDeviceRegistration,
  revokeMobileInstallation,
  suspendMobileDeviceRegistration,
} from '@/lib/mobile-device-client';
import { bootstrapSchema, driversSchema, loadsSchema } from '@/lib/schemas';
import { cachedApiRequest } from '@/offline/snapshot';
import {
  isCoreWorkspaceReady,
  isWorkspaceRenderable,
  resolveWorkspaceAvailability,
} from '@/providers/workspace-availability';
import { useAppMutations } from '@/providers/app-mutations';
import { useDemoOutboxReset } from '@/providers/use-demo-outbox-reset';
import { useDriverTripWork } from '@/providers/use-driver-trip-work';
import { useStableCallback } from '@/providers/use-stable-callback';
import { useSessionDeadline } from '@/providers/use-session-deadline';
import { asError, fallbackProfile, type AppContextValue } from '@/providers/app-context-contract';
import { bindActorScope } from '@/lib/actor-scope';
import {
  actorScopeForProfile,
  useActorScopeBinding,
} from '@/providers/actor-scope-binding';
import { assertSignOutSafe } from '@/providers/workspace-switch-gate';
import { runSignOut } from '@/providers/sign-out-sequence';
import { clearStoredMobileOrganization, storedActiveMobileOrganization } from '@/lib/mobile-organizations';
import { selectMobileOrganizationWithDeviceFence as selectMobileOrganization } from '@/lib/mobile-workspace-notifications';
import { useOrganizationWorkspace } from '@/providers/use-organization-workspace';
import { bindWorkspaceSession, beginWorkspaceIntent, useWorkspaceRecovery } from '@/providers/use-workspace-recovery';
import { combinedDriverWorkState, driverCoreQueriesSettled } from '@/providers/driver-workspace-contract';
import { enqueueContentIntent } from '@/offline/driver-outbox';
import { demoProfile, visibleDemoLoads } from '@/domain/fixtures';
import { withDemoSignatureOverride } from '@/domain/demo-signatures';
import { runDemoWorkflow } from '@/domain/demo-workflow';
import { useDemoLoadOverrides } from '@/providers/use-demo-load-overrides';
import type {
  AppRole,
  MobileDriver,
  MobileLoad,
  MobileProfile,
} from '@/domain/types';

const AppContext = createContext<AppContextValue | null>(null);
// Demo data is a development-only QA artifact. Canonical Release builds read
// a signed, verifier-enforced runtime contract instead of public env flags.
const demoEnabled = mobileRuntimeModes.demoMode;
const NO_DIRECT_WORK: MobileDirectWorkLoad[] = [];

export function AppProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const {
    data: sessionData,
    error: sessionError,
    isPending: sessionIsPending,
    refetch: refetchSession,
  } = authClient.useSession();
  const sessionDeadlinePassed = useSessionDeadline(sessionIsPending);

  const authSessionState = resolveAuthSessionState(
    sessionData,
    sessionError,
    sessionIsPending && !sessionDeadlinePassed
  );
  const sessionIdentity = authSessionState.identity;
  const authenticatedUserId = sessionIdentity?.userId ?? null;
  const authenticatedSessionId = sessionIdentity?.sessionId ?? null;
  bindWorkspaceSession(authenticatedUserId, authenticatedSessionId);
  const hasAuthenticatedSession =
    authSessionState.status === 'authenticated';
  const authenticationError = authSessionState.error;
  const workspaceSwitching = useRef(false);
  const {
    activeOrganizationId: selectedOrganizationId,
    boundary: organizationBoundary,
    query: organizationsQuery,
    workspaceCacheScope,
  } = useOrganizationWorkspace({
    authenticatedUserId,
    hasAuthenticatedSession,
    demoEnabled,
  });
  const workspaceRecovery = useWorkspaceRecovery(authenticatedUserId, asError(organizationsQuery.error), refetchSession);
  const activeOrganizationId = workspaceRecovery.error ? null : selectedOrganizationId;
  const [demoRole, setDemoRole] = useState<AppRole>('owner');
  // M-32: `commitDemoLoadOverrides`/`demoLoadWithOverrides` answer "what did
  // the prior demo command just do" within the SAME synchronous pass a
  // second command runs in — neither `demoLoadOverrides` nor a `useMemo`
  // `loads` can. See `demo-overrides.ts` / `use-demo-load-overrides.ts`.
  const { demoLoadOverrides, commitDemoLoadOverrides, demoLoadWithOverrides } =
    useDemoLoadOverrides(demoRole);
  // C-48: this state resets on every mount but the driver outbox does not —
  // see `use-demo-outbox-reset.ts` for why that leaves a stale tombstone.
  useDemoOutboxReset(demoEnabled);

  const bootstrap = useQuery({
    queryKey: ['mobile-bootstrap', authenticatedUserId, workspaceCacheScope],
    queryFn: () => {
      if (!authenticatedUserId || !activeOrganizationId) {
        throw new Error('Authentication and an organization are required.');
      }
      return cachedApiRequest(
        `${authenticatedUserId}:${activeOrganizationId}:bootstrap`,
        '/api/mobile/v1/bootstrap',
        bootstrapSchema
      );
    },
    enabled:
      !demoEnabled &&
      authenticatedUserId !== null &&
      activeOrganizationId !== null,
  });
  const loadQuery = useQuery({
    queryKey: ['mobile-loads', authenticatedUserId, workspaceCacheScope],
    queryFn: () => {
      if (!authenticatedUserId || !activeOrganizationId) {
        throw new Error('Authentication and an organization are required.');
      }
      return cachedApiRequest(
        `${authenticatedUserId}:${activeOrganizationId}:loads`,
        '/api/mobile/v1/loads',
        loadsSchema
      );
    },
    enabled:
      !demoEnabled &&
      authenticatedUserId !== null &&
      activeOrganizationId !== null,
  });
  const operationsRole = bootstrap.data?.data.role;
  const tripWorkQuery = useDriverTripWork(
    demoEnabled ? null : authenticatedUserId,
    operationsRole,
    activeOrganizationId
  );
  const canReadDrivers =
    operationsRole === 'owner' ||
    operationsRole === 'admin' ||
    operationsRole === 'dispatcher';
  const driverQuery = useQuery({
    queryKey: [
      'mobile-drivers',
      authenticatedUserId,
      workspaceCacheScope,
    ],
    queryFn: () => apiRequestWithDeadline('/api/drivers', driversSchema),
    enabled:
      !demoEnabled &&
      authenticatedUserId !== null &&
      activeOrganizationId !== null &&
      canReadDrivers,
  });
  const {
    assignmentMutation,
    checkinMutation,
    driverStatusMutation,
    workflowMutation,
  } = useAppMutations();
  const profile = useMemo<MobileProfile>(() => {
    if (demoEnabled) return demoProfile(demoRole);
    if (!bootstrap.data) return fallbackProfile();
    const data = bootstrap.data.data;
    return {
      id: data.user.id,
      name: data.user.name ?? data.user.email,
      email: data.user.email,
      organizationId: data.organization.id,
      organizationName: data.organization.name,
      role: data.role,
      driverId: data.driverId,
      driverAvailability: data.driverAvailability
        ? {
            status: data.driverAvailability.availabilityStatus,
            note: data.driverAvailability.availabilityNote,
            updatedAt: data.driverAvailability.availabilityUpdatedAt,
          }
        : null,
      capabilities: data.capabilities,
      mapboxPublicToken: data.mapboxPublicToken ?? null,
    };
  }, [bootstrap.data, demoRole]);
  useActorScopeBinding(workspaceRecovery.error ? fallbackProfile() : profile);

  const loads = useMemo<MobileLoad[]>(
    () =>
      demoEnabled
        ? visibleDemoLoads(demoRole).map((load) => ({
            ...load,
            ...demoLoadOverrides[load.id],
          }))
        : ((loadQuery.data?.data.loads ?? []) as MobileLoad[]),
    [demoLoadOverrides, demoRole, loadQuery.data]
  );
  const trips = useMemo<MobileTripWorkTrip[]>(
    () => (demoEnabled ? [] : (tripWorkQuery.data?.data.trips ?? [])),
    [tripWorkQuery.data]
  );
  const directWorkLoads = tripWorkQuery.data?.data.directLoads ?? NO_DIRECT_WORK;
  const drivers = useMemo<MobileDriver[]>(
    () => (demoEnabled ? [] : ((driverQuery.data ?? []) as MobileDriver[])),
    [driverQuery.data]
  );

  // Whether a failing query blanks the screen or merely marks it stale.
  const requiresTripWork = operationsRole === 'driver';
  const queriesSettled = driverCoreQueriesSettled({
    bootstrapFetching: bootstrap.fetchStatus === 'fetching',
    directLoadsFetching: loadQuery.fetchStatus === 'fetching',
    tripWorkFetching: tripWorkQuery.fetchStatus === 'fetching',
    requiresTripWork,
  });

  // A driver's core workspace includes the Trip snapshot. The roster remains
  // supplementary because it has no offline snapshot and drivers never need it.
  const coreBootstrapState = {
    hasData: Boolean(bootstrap.data),
    error: asError(bootstrap.error),
  };
  const coreLoadsState = combinedDriverWorkState({
    directLoads: { hasData: Boolean(loadQuery.data), error: asError(loadQuery.error) },
    tripWork: {
      hasData: Boolean(tripWorkQuery.data),
      error: asError(tripWorkQuery.error),
    },
    requiresTripWork,
  });

  const coreReady =
    organizationBoundary.ready &&
    isCoreWorkspaceReady({
      sessionIsPending,
      hasAuthenticatedSession,
      bootstrap: coreBootstrapState,
      loads: coreLoadsState,
      queriesSettled,
    });

  // Readiness LATCHES per signed-in actor: see `isWorkspaceRenderable`. The
  // latch used to be a ref written during render, which is impure and could not
  // be regression-tested without a renderer.
  const isReadyNow = isWorkspaceRenderable({
    demoEnabled,
    coreReady,
    authenticatedUserId,
    bootstrap: coreBootstrapState,
    loads: coreLoadsState,
  });

  const availability = resolveWorkspaceAvailability({
    // Demo is a self-contained QA workspace. A stale real-session transport
    // error must never blank it before a tester can reach the flows.
    authenticationError: demoEnabled
      ? null
      : organizationBoundary.error ?? authenticationError ?? null,
    bootstrap: coreBootstrapState,
    loads: coreLoadsState,
    drivers: canReadDrivers
      ? { hasData: Boolean(driverQuery.data), error: asError(driverQuery.error) }
      : null,
  });

  const switchOrganization = useStableCallback<
    AppContextValue['switchOrganization']
  >(async (orgId) => {
    if (demoEnabled) throw new Error('Workspaces require live data.');
    if (orgId === activeOrganizationId) return;
    if (workspaceSwitching.current) {
      throw new Error('A workspace change is already in progress.');
    }
    if (queryClient.isMutating() > 0) {
      throw new Error('Wait for the current action to finish before switching.');
    }
    if (!authenticatedUserId || !organizationsQuery.data) {
      throw new Error('Refresh company access before switching workspaces.');
    }
    const continuation = beginWorkspaceIntent(authenticatedUserId);
    workspaceSwitching.current = true;
    try {
      // No old-tenant response may land after the cookie changes.
      await queryClient.cancelQueries();
      continuation.assertCurrent();
      const selected = await selectMobileOrganization(
        authenticatedUserId,
        orgId, continuation
      );
      continuation.assertCurrent();
      workspaceRecovery.clear(continuation);
      const membershipList = organizationsQuery.data;
      queryClient.removeQueries();
      queryClient.getMutationCache().clear();
      queryClient.setQueryData(
        ['mobile-organizations', authenticatedUserId],
        { ...membershipList, activeOrgId: selected }
      );
    } catch (cause) {
      workspaceRecovery.capture(cause, continuation);
      throw cause;
    } finally {
      continuation.release(); workspaceSwitching.current = false;
    }
  });
  const refresh = useStableCallback<AppContextValue['refresh']>(async () => {
    if (demoEnabled) return;
    if (!authenticatedUserId) {
      await refetchSession();
      return;
    }
    if (await workspaceRecovery.recover()) return;
    const refreshedOrganizations = await organizationsQuery.refetch();
    const refreshedOrganizationId =
      refreshedOrganizations.data?.activeOrgId ??
      (refreshedOrganizations.isError
        ? storedActiveMobileOrganization(authenticatedUserId)
        : null);
    // A new selection changes every tenant query key. Let that render enable
    // the new queries instead of manually refetching closures from the old key.
    if (
      !refreshedOrganizationId ||
      refreshedOrganizationId !== activeOrganizationId
    ) {
      return;
    }
    await Promise.all([
      bootstrap.refetch(),
      loadQuery.refetch(),
      ...(requiresTripWork ? [tripWorkQuery.refetch()] : []),
      ...(canReadDrivers ? [driverQuery.refetch()] : []),
    ]);
  });
  // Selectors must see this render's snapshot before passive effects run.
  const getLoad = useCallback<AppContextValue['getLoad']>(
    (id) => loads.find((load) => load.id === id) ?? null,
    [loads]
  );
  const getTrip = useCallback<AppContextValue['getTrip']>(
    (id) => trips.find((trip) => trip.id === id) ?? null,
    [trips]
  );

  const recordDemoSignature: AppContextValue['recordDemoSignature'] =
    useStableCallback((loadId, vehicleId, phase) => {
      if (!demoEnabled) return;
      const load = demoLoadWithOverrides(loadId);
      const at = new Date().toISOString();
      commitDemoLoadOverrides((previous) =>
        withDemoSignatureOverride(previous, load, { loadId, vehicleId, phase, at })
      );
    });
  const executeWorkflow = useStableCallback<AppContextValue['executeWorkflow']>(
    async (loadId, command, options) => {
      if (!demoEnabled) {
        await workflowMutation.mutateAsync({ command, loadId, options });
        return;
      }
      // M-32: the store-backed merge, NOT the `loads` memo — a
      // `sign-inspection` committed earlier in this same pass must be
      // visible here even though React has not re-rendered `loads` yet.
      const load = demoLoadWithOverrides(loadId);
      if (!load) throw new Error('Load not found.');
      // The demo ENGINE lives in `domain/demo-workflow.ts`, beside the refusals
      // it raises, so it is asserted in node. This only applies what it returns.
      const patch = runDemoWorkflow(
        load,
        command,
        options,
        new Date().toISOString()
      );
      commitDemoLoadOverrides((current) => ({
        ...current,
        [loadId]: { ...current[loadId], ...patch },
      }));
    }
  );
  const assignDriver = useStableCallback<AppContextValue['assignDriver']>(
    async (loadId, driverId) => {
      if (demoEnabled) throw new Error('Dispatch commands require live data.');
      await assignmentMutation.mutateAsync({ driverId, loadId });
    }
  );
  const reportVehicleMissing: AppContextValue['reportVehicleMissing'] =
    useStableCallback(async (loadId, vehicleId, summary) => {
      if (!demoEnabled) {
        // DURABLE. This was a direct POST, so a report made in a yard with no
        // signal was lost outright — and a car that is not there is the one
        // fact a stop cannot proceed without. `useOfflineSync().queueVehicleMissing`
        // is what the screens call; this path exists for callers that only
        // hold the app context.
        await enqueueContentIntent({
          loadId,
          kind: 'vehicle-missing',
          entityKey: vehicleId,
          payload: { kind: 'vehicle-missing', value: { vehicleId, summary } },
        });
        return;
      }
      // Demo mode records the report locally rather than refusing it. A
      // button that only ever errors is the same dead end this whole change
      // exists to remove, and the Simulator matrix needs the reported state
      // to render. It stops there: waiving is an office authorization and
      // has no local equivalent.
      const load = demoLoadWithOverrides(loadId);
      if (!load) throw new Error('Load not found.');
      commitDemoLoadOverrides((current) => ({
        ...current,
        [loadId]: {
          ...current[loadId],
          vehicles: load.vehicles.map((vehicle) =>
            vehicle.id === vehicleId
              ? {
                  ...vehicle,
                  exception: {
                    id: `demo-exception-${vehicleId}`,
                    vehicleId,
                    code: 'VehicleMissing',
                    status: 'Open',
                    summary,
                    reportedAt: new Date().toISOString(),
                    waivedAt: null,
                    waiveReason: null,
                  },
                }
              : vehicle
          ),
        },
      }));
    });
  const setLoadDelay = useStableCallback<AppContextValue['setLoadDelay']>(
    async (loadId, reason) => {
      if (demoEnabled) throw new Error('Delay commands require live data.');
      // DURABLE, for the same reason as the report above: a delay is reported
      // from exactly the places a phone has no signal.
      await enqueueContentIntent({
        loadId,
        kind: 'delay-report',
        entityKey: null,
        payload: { kind: 'delay-report', value: { reason } },
      });
    }
  );
  const recordPhoneCheckin: AppContextValue['recordPhoneCheckin'] =
    useStableCallback(async (loadId, note) => {
      if (demoEnabled) throw new Error('Check-ins require live data.');
      await checkinMutation.mutateAsync({ loadId, note });
    });
  const setDriverStatus = useStableCallback<AppContextValue['setDriverStatus']>(
    async (driverId, status) => {
      if (demoEnabled) throw new Error('Driver status requires live data.');
      await driverStatusMutation.mutateAsync({ driverId, status });
    }
  );
  const signOut = useStableCallback<AppContextValue['signOut']>(() =>
    runSignOut({
      scope: actorScopeForProfile(profile),
      assertDrained: assertSignOutSafe,
      suspendRegistration: suspendMobileDeviceRegistration,
      revokeInstallation: revokeMobileInstallation,
      resumeRegistration: resumeMobileDeviceRegistration,
      closeServerSession: async () => {
        const result = await authClient.signOut();
        if (result.error) {
          throw new Error(
            result.error.message ?? 'The server rejected the request.'
          );
        }
      },
      clearLocalData: () => {
        queryClient.clear();
        void clearStoredMobileOrganization();
        // Unbound here as well as by the next render's `useActorScopeBinding`:
        // anything that reaches a durable store between this callback and that
        // render must refuse rather than write under the departing actor.
        bindActorScope(null);
      },
    })
  );

  const value = useMemo<AppContextValue>(
    () => ({
      profile,
      loads,
      directWorkLoads,
      trips,
      drivers,
      driversLoading: driverQuery.isPending && canReadDrivers,
      driversUnavailable:
        canReadDrivers && !!driverQuery.error && !driverQuery.data,
      organizations: organizationsQuery.data?.organizations ?? [],
      organizationsLoading: organizationsQuery.isPending,
      organizationsUnavailable:
        !!organizationsQuery.error && !organizationsQuery.data,
      authenticationKey: demoEnabled
        ? 'demo'
        : authenticatedSessionId && activeOrganizationId
          ? `${authenticatedSessionId}:${activeOrganizationId}`
          : null,
      isDemo: demoEnabled,
      // A snapshot or a failed background refresh both mean this view may be stale.
      usingOfflineData:
        !demoEnabled &&
        Boolean(
          bootstrap.data?.fromCache ||
            loadQuery.data?.fromCache ||
            tripWorkQuery.data?.fromCache ||
            availability.degraded
        ),
      isReady: !workspaceRecovery.error && isReadyNow,
      needsAuth:
        !demoEnabled && authSessionState.status === 'signed-out',
      error: workspaceRecovery.error ?? availability.fatalError,
      setDemoRole,
      refresh,
      switchOrganization,
      getLoad,
      getTrip,
      recordDemoSignature,
      executeWorkflow,
      assignDriver,
      reportVehicleMissing,
      setLoadDelay,
      recordPhoneCheckin,
      setDriverStatus,
      operationsPending:
        assignmentMutation.isPending ||
        checkinMutation.isPending ||
        driverStatusMutation.isPending,
      workflowPending: workflowMutation.isPending,
      // Stays inline: `validateAppProviderAuthDataflow` pins this property's shape.
      signIn: async () => {
        const result = await authClient.signIn.social({
          provider: MOBILE_AUTH_PROVIDER,
          callbackURL: MOBILE_AUTH_CALLBACK_PATH,
        });
        if (result.error) throw new Error(result.error.message ?? 'Sign in failed');
        resumeMobileDeviceRegistration();
      },
      signOut,
    }),
    [
      // Event handlers stay stable; render selectors follow their data snapshots.
      assignDriver,
      assignmentMutation.isPending,
      activeOrganizationId,
      authenticatedSessionId,
      authSessionState.status,
      availability,
      bootstrap.data,
      canReadDrivers,
      checkinMutation.isPending,
      directWorkLoads,
      driverQuery,
      drivers,
      driverStatusMutation.isPending,
      executeWorkflow,
      getLoad,
      getTrip,
      isReadyNow,
      loadQuery.data,
      loads,
      organizationsQuery.data,
      organizationsQuery.error,
      organizationsQuery.isPending,
      profile,
      recordDemoSignature,
      recordPhoneCheckin,
      refresh,
      reportVehicleMissing,
      setDemoRole,
      setDriverStatus,
      setLoadDelay,
      signOut,
      switchOrganization,
      trips,
      tripWorkQuery.data,
      workflowMutation.isPending,
      workspaceRecovery.error,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}
