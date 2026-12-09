import { syncExternalInspectionOutbox, retryExternalInspectionOutbox } from "@/external-inspection/external-inspection-outbox";
import * as Network from 'expo-network';
import { AppState, type AppStateStatus } from 'react-native';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  clearRefusalBackoff,
  loadSessionByKey,
  pendingSessionKeys,
  releaseConfirmsAwaitingPrerequisite,
  retireSupersededConfirms,
} from '@/inspection/repository';
import {
  newSyncRecoveryState,
  runOneShotRecoveries,
} from './sync-recoveries';
import { invalidateAfterSyncPass } from './sync-invalidation';
import { recoveryScopeKey } from './sync-recovery-gate';
import {
  financeRefreshRequired,
  triggerAlwaysRefreshesFinance,
  type SyncTrigger,
} from '@/offline/sync-trigger';
import { synchronizeOperationsOutbox } from '@/offline/operations-outbox';
import { syncInspectionSession } from '@/inspection/sync';
import {
  clearDriverRefusalBackoff,
} from '@/offline/driver-outbox';
import { useDriverQueue } from './driver-queue';
import { syncDriverOutbox } from '@/offline/driver-outbox-sync';
import {
  runSyncQueue,
  type SyncQueueFailure,
} from '@/offline/sync-isolation';
import {
  chainLandedConfirmations,
  readConfirmState,
} from '@/offline/driver-outbox-chain';
import {
  clearTripRefusalBackoff,
} from '@/offline/trip-outbox';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';
import { pendingDraftKeys as pendingPtiDraftKeys } from '@/pti/pti-repository';
import type { PtiTodayTruth } from '@/pti/pti-reconcile';
import { syncPtiDraft, type PtiTemplateLookup } from '@/pti/pti-sync';
import { ptiTodayQueryKey } from '@/pti/use-pti';
import type { PtiTodayResponse } from '@/pti/pti-schemas';
import type { CachedResult } from '@/offline/snapshot';
import { useApp } from './app-provider';
import { useOfflineQueueSummary } from './use-offline-queue-summary';
import { useTripQueue } from './use-trip-queue';
import { syncTripCommandQueue } from './sync-trip-command-queue';
import { nextOfflineRetryAt } from './offline-retry-schedule';
import type { OfflineSyncContextValue } from './offline-sync-context-contract';
import { assertWorkspaceSwitchSafe } from './workspace-switch-gate';

const OfflineSyncContext = createContext<OfflineSyncContextValue | null>(null);

export function OfflineSyncProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const {
    authenticationKey,
    error,
    executeWorkflow,
    getLoad,
    isDemo,
    isReady,
    needsAuth,
    profile,
    recordDemoSignature,
    refresh,
    reportVehicleMissing,
  } = useApp();
  const tripOutboxScope = useMemo<TripOutboxScope | null>(
    () =>
      profile.id !== 'signed-out' && profile.organizationId
        ? { userId: profile.id, orgId: profile.organizationId }
        : null,
    [profile.id, profile.organizationId]
  );
  const {
    loadSummaries,
    loadIntents,
    pendingIntents,
    tripIntents,
    refreshSummary,
  } = useOfflineQueueSummary(tripOutboxScope);
  const [syncFailures, setSyncFailures] = useState<SyncQueueFailure[]>([]);
  const running = useRef<Promise<void> | null>(null);
  const workspaceSwitchInProgress = useRef(false);
  /** Someone asked for a sync while one was already running. See `syncNow`. */
  const rerunRequested = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const executeWorkflowRef = useRef(executeWorkflow);
  const refreshRef = useRef(refresh);
  // Read through a ref like the two above: the sync pass is a long-lived async
  // loop, and capturing `getLoad` from the render that started it would read a
  // load list that is already stale by the time the loop gets there.
  const getLoadRef = useRef(getLoad);
  const recoveries = useRef(newSyncRecoveryState());
  /**
   * A perceivable trigger arrived and its finance refetch has not been spent.
   *
   * ACCUMULATED rather than read straight off the trigger, because `syncNow`
   * coalesces: a foregrounding that lands while a pass is in flight returns
   * that pass and would otherwise lose its trigger entirely. Set before the
   * coalesce check, cleared at the invalidation, so the forcing survives into
   * whichever pass gets there — the running one, or the `rerunRequested`
   * re-entry after it.
   */
  const forcedFinanceRefresh = useRef(false);
  const syncNowRef = useRef<(trigger?: SyncTrigger) => Promise<void>>(
    async () => undefined
  );

  useEffect(() => {
    executeWorkflowRef.current = executeWorkflow;
    refreshRef.current = refresh;
    getLoadRef.current = getLoad;
  }, [executeWorkflow, getLoad, refresh]);

  // The submission command only stores a `templateId`; the full checklist
  // template it needs to rebuild the submitted item list lives wherever
  // `usePtiToday` already cached it (the react-query cache, itself backed by
  // the offline snapshot). A driver can only have queued a submission after
  // loading that checklist once, so this is always populated by the time a
  // submit command exists.
  const ptiTemplateLookup: PtiTemplateLookup = useCallback(
    (templateId) => {
      const cached = queryClient.getQueryData<CachedResult<PtiTodayResponse>>(
        ptiTodayQueryKey(profile.id, profile.organizationId)
      );
      return cached?.data.templates.find((template) => template.id === templateId) ?? null;
    },
    [profile.id, profile.organizationId, queryClient]
  );

  // The same cache the template lookup reads, for the same reason: the launch
  // reconcile needs the SERVER's answer for this shift, and `usePtiToday` has
  // already put it here (backed by the offline snapshot, so it survives a cold
  // start with no radio). Null until the driver has loaded PTI once — the
  // reconcile then simply does not run, which is correct: with no server truth
  // there is nothing to reconcile against.
  const ptiTodayTruth = useCallback((): PtiTodayTruth | null => {
    const cached = queryClient.getQueryData<CachedResult<PtiTodayResponse>>(
      ptiTodayQueryKey(profile.id, profile.organizationId)
    );
    if (!cached) return null;
    return {
      shiftDate: cached.data.shiftDate,
      preTripCompleted: cached.data.today.preTrip.completed,
      postTripCompleted: cached.data.today.postTrip.completed,
    };
  }, [profile.id, profile.organizationId, queryClient]);

  const syncNow = useCallback(async (trigger: SyncTrigger = 'manual') => {
    if (workspaceSwitchInProgress.current) return;
    // BEFORE the coalesce check, deliberately — see `forcedFinanceRefresh`.
    if (triggerAlwaysRefreshesFinance(trigger)) forcedFinanceRefresh.current = true;
    // A pass is already in flight. Joining it is right for the automatic
    // triggers — but a driver who just tapped Arrived may have enqueued their
    // intent AFTER this pass walked the outbox, and nothing else would fire
    // until the next network flip or app foregrounding. Mark the run dirty and
    // re-enter once, which is bounded: the flag is set only by a real call, and
    // the store's own change listener refreshes the summary rather than syncing.
    if (running.current) {
      rerunRequested.current = true;
      return running.current;
    }
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    const run = (async () => {
      if (!isReady || needsAuth) {
        await refreshSummary();
        return;
      }
      // Re-arm the authentication block, revive the workflow refusals an older
      // build killed, and re-encode + requeue the photos a 413 killed. Split
      // into `sync-recoveries.ts` at this file's 600-line ceiling; the 413 heal
      // has to reach `expo-image-manipulator`, which cannot be imported by
      // anything the node test suite loads, and that module is the boundary.
      //
      // This await covers the resumes only — the 413 heal runs detached, so a
      // vehicle's worth of full-resolution decodes never gates the queues
      // below. `onHealed` is how its result rejoins: `syncNowRef` rather than
      // `syncNow` for the same reason the retry timer uses it, and it either
      // starts a pass or coalesces into the one still running.
      await runOneShotRecoveries(
        recoveries.current,
        authenticationKey,
        tripOutboxScope,
        ptiTodayTruth(),
        () => {
          void syncNowRef.current('store-change');
        }
      );
      // EACH QUEUE IN ITS OWN BOUNDARY.
      //
      // Every one of these stores fails LOUD on a document it cannot read —
      // `readOutboxUnsafe` throws rather than silently discarding a driver's
      // queued work, and that is right. Run straight-line, though, and one
      // corrupt document threw out of the middle of this pass: every queue
      // after it, every C-4 invalidation, the summary refresh and the arming of
      // the app's only self-retry timer never ran again on any trigger, with the
      // rejection swallowed by `void syncNow()`. A driver's messages and PTI
      // submissions would sit undelivered while the app looked healthy.
      //
      // The failures are COLLECTED, not discarded — see `syncFailures`.
      const failures: SyncQueueFailure[] = [];
      const fail = (failure: SyncQueueFailure) => failures.push(failure);

      await runSyncQueue(
        'inspection',
        async () => {
          const keys = await pendingSessionKeys();
          // Retire confirms the load has already overtaken BEFORE draining, so
          // the pass does not spend a request re-sending one that cannot be
          // accepted — and so the banner is right the first time the driver
          // looks at it. This is the layer that can do it: the sync code holds
          // sessions and commands and never loads, so the observed state has to
          // be injected from here.
          const retiredLoadIds = new Set<string>();
          for (const key of keys) {
            const session = await loadSessionByKey(key);
            if (!session || retiredLoadIds.has(session.loadId)) continue;
            retiredLoadIds.add(session.loadId);
            const observed = getLoadRef.current(session.loadId)?.workflow.state;
            await retireSupersededConfirms(session.loadId, observed);
            // The other direction, and it is not symmetric with the retire above.
            // That one drops a confirm the load has OVERTAKEN; this one revives
            // one the load had not yet REACHED — the wedge the Simulator matrix
            // found, where a stop signed from `PickupArrived` was refused for a
            // `validate-vin` that had not landed and went terminal at attempt one.
            // Runs before the drain so the released command is eligible in this
            // same pass rather than the next one.
            await releaseConfirmsAwaitingPrerequisite(session.loadId, observed);
          }
          for (const key of keys) {
            await syncInspectionSession(key, {
              authenticationKey,
              isDemo,
              executeWorkflow: executeWorkflowRef.current,
              onDemoSigned: recordDemoSignature,
            });
          }
        },
        fail
      );

      // AFTER the inspection queue, deliberately. The confirmations live there,
      // and running this first would mean every `start-transit` in the outbox
      // waited a whole pass behind a confirm that was about to be sent anyway.
      // Reading the confirm state here — the one layer that can see both stores
      // — is what turns "signed" into "in transit" without a second driver tap.
      //
      // Reads BOTH stores, so it is inside the driver-commands boundary: a
      // corrupt inspection document must not take the driver outbox down with
      // it, and the reverse is already covered above.
      const driverSummary = await runSyncQueue(
        'driver-commands',
        async () => {
          const confirmState = await readConfirmState();
          await chainLandedConfirmations(
            confirmState.landed,
            (loadId) => getLoadRef.current(loadId)?.workflow.state,
            (loadId) => getLoadRef.current(loadId) !== null
          );
          return syncDriverOutbox({
            authenticationKey,
            isDemo,
            executeWorkflow: executeWorkflowRef.current,
            gates: confirmState.gates,
            observedState: (loadId) => getLoadRef.current(loadId)?.workflow.state,
            observedVehicleId: (loadId) =>
              getLoadRef.current(loadId)?.workflow.vehicleId,
          });
        },
        fail
      );

      // Trip execution stays behind BOTH evidence authorities: inspection is
      // drained first, then COD reports in driver-commands. The remaining keys
      // are real barriers, not timing guesses, and the server rechecks them.
      const tripSummary = tripOutboxScope
        ? await runSyncQueue(
            'trip-commands',
            () => syncTripCommandQueue(tripOutboxScope, authenticationKey),
            fail
          )
        : undefined;

      await runSyncQueue(
        'operations',
        async () => {
          if (profile.id === 'signed-out' || !profile.organizationId) return;
          await synchronizeOperationsOutbox({
            userId: profile.id,
            orgId: profile.organizationId,
          });
        },
        fail
      );

      if (!isDemo && authenticationKey) {
        const key = authenticationKey;
        await runSyncQueue("external-inspection", () => syncExternalInspectionOutbox(key), fail);
      }
      const ptiSynced =
        (await runSyncQueue(
          'pti',
          async () => {
            const ptiKeys = await pendingPtiDraftKeys();
            let synced = false;
            for (const key of ptiKeys) {
              const summary = await syncPtiDraft(key, ptiTemplateLookup, {
                demo: isDemo,
                authenticationKey,
              });
              if (summary.completed > 0) synced = true;
            }
            return synced;
          },
          fail
        )) ?? false;

      setSyncFailures(failures);
      // Spent HERE, once, whichever pass reaches this line first.
      const refreshFinance = financeRefreshRequired(
        forcedFinanceRefresh.current,
        driverSummary?.completed ?? 0
      );
      forcedFinanceRefresh.current = false;
      // The C-4 fan-out lives in `sync-invalidation.ts` — one auditable
      // inventory of every query root a pass can stale, rather than fifty lines
      // of spread-conditionals inside this effect.
      await invalidateAfterSyncPass(queryClient, {
        profileId: profile.id,
        organizationId: profile.organizationId,
        authenticationKey,
        ptiSynced,
        workSynced: (driverSummary?.completed ?? 0) > 0 || (tripSummary?.completed ?? 0) > 0,
        refreshFinance,
      });
      if ((tripSummary?.completed ?? 0) > 0) {
        await queryClient.invalidateQueries({ queryKey: ['mobile-trip-work'] });
      }
      await refreshRef.current();
      // Isolated for the same reason as the queues themselves: `refreshSummary`
      // READS every store, so an unreadable document here would strand the
      // retry timer below — the one thing that gets the app back without a
      // radio flip or a foregrounding.
      await runSyncQueue('driver-commands', () => refreshSummary(), fail);
      setSyncFailures(failures);
      const nextRetryAt = await nextOfflineRetryAt(tripOutboxScope, fail);
      if (nextRetryAt) {
        const delay = Math.max(100, new Date(nextRetryAt).getTime() - Date.now());
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          void syncNowRef.current('retry-timer');
        }, delay);
      }
    })().finally(() => {
      running.current = null;
      if (rerunRequested.current) {
        rerunRequested.current = false;
        // `store-change`, NOT the original trigger — which is not lost: if the
        // coalesced caller was perceivable it already set `forcedFinanceRefresh`
        // before returning this pass, and that ref is what this re-entry reads.
        void syncNowRef.current('store-change');
      }
    });
    running.current = run;
    return run;
  }, [
    authenticationKey,
    isDemo,
    isReady,
    needsAuth,
    profile.id,
    profile.organizationId,
    ptiTemplateLookup,
    ptiTodayTruth,
    queryClient,
    recordDemoSignature,
    refreshSummary,
    tripOutboxScope,
  ]);

  useEffect(() => {
    syncNowRef.current = syncNow;
  }, [syncNow]);

  /**
   * Through the REF, and `syncNow` is deliberately NOT a dep (C-46,
   * D-2026-0817-2). Listing it closed a loop: a pass ends with
   * `refreshRef.current()`, that refetch hands React Query new data, the app
   * provider's value memo rebuilt, and its inline callbacks —
   * `recordDemoSignature`, which `syncNow` lists — came back new. So `syncNow`
   * was new, this effect re-fired, the next pass started: one full pass every
   * ~4s, measured. 2608.19.2 only made it VISIBLE, by invalidating the finance
   * keys on every `mount`. The effect above assigns the ref and runs first
   * (effects fire in source order), and the deps left mean "start syncing" — a
   * sign-in flips them, and still fires this.
   */
  // `recoveryScopeKey` is a dep for a MEASURED reason (walk 2026-09-09): on a
  // cold start this effect can fire with `isReady` true and `profile` still the
  // signed-out fallback, so the pass runs with NO bound actor and the one-shot
  // recoveries — which mutate three per-actor stores — no-op by design. Without
  // this dep they would stay un-run for the whole launch, and those sweeps are
  // what revive a 401-blocked submission. Keyed on the actor, not the object,
  // so it fires once when the scope binds and not on every render.
  const scopeKey = recoveryScopeKey(tripOutboxScope);
  useEffect(() => {
    if (isReady && !needsAuth && !error) void syncNowRef.current('mount');
  }, [error, isReady, needsAuth, scopeKey]);

  // Through the ref too: both re-SUBSCRIBED on every `syncNow` change (above).
  useEffect(() => {
    const network = Network.addNetworkStateListener((state) => {
      if (state.isConnected !== false && state.isInternetReachable !== false) {
        // The flapping trigger, and the one PR 376's gate was really written
        // for. Stays gated on a real completion.
        void syncNowRef.current('network');
      }
    });
    const appState = AppState.addEventListener(
      'change',
      (state: AppStateStatus) => {
        if (state === 'active') void syncNowRef.current('foreground');
      }
    );
    return () => {
      network.remove();
      appState.remove();
    };
  }, []);

  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    []
  );

  /**
   * The driver asked for this one.
   *
   * A refused command sits on a backoff, and the eligible-command selector
   * skips anything not yet due — so a plain `syncNow()` behind a button the
   * driver just pressed does nothing visible. Clearing the backoff first is
   * what makes "Sync" mean sync. Only this path may do it; every automatic
   * trigger keeps the backoff.
   */
  const retryNow = useCallback(
    async (loadId?: string) => {
      // Drain any run already in flight FIRST. `syncNow` coalesces onto a
      // running pass and returns it, so clearing the backoff mid-run can land
      // after that pass has already chosen its commands — and the driver, who
      // just pressed a button, watches nothing happen.
      if (running.current) await running.current.catch(() => undefined);
      // BOTH queues. The driver pressed one button about one load and does not
      // know there are two stores behind it; clearing only the inspection
      // backoff would leave a refused arrival sitting out a timer nobody can see
      // while the banner it feeds says the driver already retried.
      await Promise.all([
        clearRefusalBackoff(loadId),
        clearDriverRefusalBackoff(loadId),
        retryExternalInspectionOutbox(),
      ]);
      await syncNow('manual');
    },
    [syncNow]
  );

  const retryTripNow = useCallback(
    async (tripId?: string) => {
      if (!tripOutboxScope) return;
      if (running.current) await running.current.catch(() => undefined);
      await clearTripRefusalBackoff(tripOutboxScope, tripId);
      await syncNow('manual');
    },
    [syncNow, tripOutboxScope]
  );

  const runWorkspaceSwitch = useCallback(
    async (changeWorkspace: () => Promise<void>) => {
      if (!tripOutboxScope) {
        throw new Error('Sign in before switching workspaces.');
      }
      if (workspaceSwitchInProgress.current) {
        throw new Error('A workspace change is already in progress.');
      }
      workspaceSwitchInProgress.current = true;
      rerunRequested.current = false;
      try {
        if (retryTimer.current) {
          clearTimeout(retryTimer.current);
          retryTimer.current = null;
        }
        if (running.current) await running.current;
        await assertWorkspaceSwitchSafe(tripOutboxScope);
        await changeWorkspace();
        setSyncFailures([]);
      } finally {
        workspaceSwitchInProgress.current = false;
      }
    },
    [tripOutboxScope]
  );

  const {
    queueWorkflow,
    queueVehicleMissing,
    queueDelayReport,
    queueCodReport,
    queueExpenseClaim,
  } = useDriverQueue(syncNow, {
    isDemo,
    recordDemoVehicleMissing: reportVehicleMissing,
  });
  const { queueTripExecution, reviewTripExecution } = useTripQueue(
    tripOutboxScope,
    syncNow
  );

  const value = useMemo(
    () => ({
      loadSummaries,
      loadIntents,
      pendingIntents,
      tripIntents,
      syncFailures,
      retryNow,
      retryTripNow,
      syncNow,
      runWorkspaceSwitch,
      queueWorkflow,
      queueVehicleMissing,
      queueDelayReport,
      queueCodReport,
      queueExpenseClaim,
      queueTripExecution,
      reviewTripExecution,
    }),
    [
      loadSummaries,
      loadIntents,
      pendingIntents,
      tripIntents,
      syncFailures,
      retryNow,
      retryTripNow,
      syncNow,
      runWorkspaceSwitch,
      queueWorkflow,
      queueVehicleMissing,
      queueDelayReport,
      queueCodReport,
      queueExpenseClaim,
      queueTripExecution,
      reviewTripExecution,
    ]
  );
  return (
    <OfflineSyncContext.Provider value={value}>
      {children}
    </OfflineSyncContext.Provider>
  );
}

export function useOfflineSync() {
  const value = useContext(OfflineSyncContext);
  if (!value) {
    throw new Error('useOfflineSync must be used inside OfflineSyncProvider');
  }
  return value;
}
