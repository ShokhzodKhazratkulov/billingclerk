import { nextExternalInspectionRetryAt } from "@/external-inspection/external-inspection-outbox";
import { nextInspectionRetryAt } from '@/inspection/repository';
import { nextDriverRetryAt } from '@/offline/driver-outbox';
import { runSyncQueue, type SyncQueueFailure } from '@/offline/sync-isolation';
import { nextTripRetryAt } from '@/offline/trip-outbox';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';
import { nextPtiRetryAt } from '@/pti/pti-repository';
import { nextFutureRetryAt } from '@/offline/retry-wake-contract';

async function nextQueueRetryAt(
  read: () => Promise<string | null>,
  now: Date
): Promise<string | null> {
  const stored = await read();
  return nextFutureRetryAt(stored ? [stored] : [], now);
}

export async function nextOfflineRetryAt(
  tripScope: TripOutboxScope | null,
  fail: (failure: SyncQueueFailure) => void,
  now: Date = new Date()
): Promise<string | null> {
  const [inspection, pti, driver, trip, external] = await Promise.all([
    runSyncQueue(
      'inspection',
      () => nextQueueRetryAt(nextInspectionRetryAt, now),
      fail
    ),
    runSyncQueue(
      'pti',
      () => nextQueueRetryAt(nextPtiRetryAt, now),
      fail
    ),
    runSyncQueue(
      'driver-commands',
      () => nextQueueRetryAt(nextDriverRetryAt, now),
      fail
    ),
    tripScope
      ? runSyncQueue(
          'trip-commands',
          () => nextQueueRetryAt(() => nextTripRetryAt(tripScope), now),
          fail
        )
      : null,
    tripScope ? runSyncQueue("external-inspection", () => nextQueueRetryAt(nextExternalInspectionRetryAt, now), fail) : null,
  ]);
  return nextFutureRetryAt(
    [inspection, pti, driver, trip, external].filter(
      (value): value is string => value !== null && value !== undefined
    ),
    now
  );
}
