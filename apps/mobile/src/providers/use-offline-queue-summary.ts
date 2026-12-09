/** One subscribed read model over the inspection, load-command, and Trip queues. */
import { useCallback, useEffect, useState } from 'react';
import {
  offlineLoadSummaries,
  subscribeOfflineStore,
  type OfflineLoadSummary,
} from '@/inspection/repository';
import {
  driverOutboxLoadSummaries,
  listDriverIntents,
  subscribeDriverOutbox,
} from '@/offline/driver-outbox';
import { mergeLoadSyncCounts } from '@/offline/driver-outbox-contract';
import { listTripIntents, subscribeTripOutbox } from '@/offline/trip-outbox';
import type { DriverIntent } from '@/offline/driver-outbox-types';
import type {
  TripExecutionIntent,
  TripOutboxScope,
} from '@/offline/trip-outbox-types';

export function useOfflineQueueSummary(scope: TripOutboxScope | null) {
  const [loadSummaries, setLoadSummaries] = useState<
    Record<string, OfflineLoadSummary>
  >({});
  const [loadIntents, setLoadIntents] = useState<Record<string, DriverIntent[]>>({});
  const [pendingIntents, setPendingIntents] = useState<DriverIntent[]>([]);
  const [tripIntents, setTripIntents] = useState<
    Record<string, TripExecutionIntent[]>
  >({});

  const refreshSummary = useCallback(async () => {
    // NOBODY SIGNED IN, nothing to read. Every durable store is per-actor now
    // (`src/lib/actor-scope.ts`) and refuses to open without one — which is the
    // point — so this hook must not ask. It runs on a store-change
    // subscription and on the signed-out branch of `syncNow`, both of which
    // `void` their promise, so a throw here would be an unhandled rejection: a
    // red box in dev and silence in prod. Clearing is also correct on its own
    // terms: the previous actor's counts must not stay on screen.
    if (!scope) {
      setLoadSummaries({});
      setLoadIntents({});
      setPendingIntents([]);
      setTripIntents({});
      return;
    }
    const [inspection, driver, intents, tripRows] = await Promise.all([
      offlineLoadSummaries(),
      driverOutboxLoadSummaries(),
      listDriverIntents(),
      listTripIntents(scope),
    ]);
    const merged: Record<string, OfflineLoadSummary> = { ...inspection };
    for (const [loadId, counts] of Object.entries(driver)) {
      merged[loadId] = mergeLoadSyncCounts(merged[loadId], counts);
    }
    setLoadSummaries(merged);
    setPendingIntents(
      intents.filter(
        (intent) => intent.supersededAt === null && intent.status !== 'done'
      )
    );
    const byLoad: Record<string, DriverIntent[]> = {};
    for (const intent of intents) {
      if (intent.loadId === null) continue;
      (byLoad[intent.loadId] ??= []).push(intent);
    }
    setLoadIntents(byLoad);
    const byTrip: Record<string, TripExecutionIntent[]> = {};
    for (const intent of tripRows) {
      (byTrip[intent.tripId] ??= []).push(intent);
    }
    setTripIntents(byTrip);
  }, [scope]);

  useEffect(() => {
    const inspection = subscribeOfflineStore(() => void refreshSummary());
    const driver = subscribeDriverOutbox(() => void refreshSummary());
    const trip = subscribeTripOutbox(() => void refreshSummary());
    return () => {
      inspection();
      driver();
      trip();
    };
  }, [refreshSummary]);

  return {
    loadSummaries,
    loadIntents,
    pendingIntents,
    tripIntents,
    refreshSummary,
  };
}
