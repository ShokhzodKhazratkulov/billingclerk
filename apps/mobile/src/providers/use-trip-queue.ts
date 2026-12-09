import { useCallback } from 'react';
import type { MobileTripExecutionCommand } from '@billingclerk/shared/mobile/trip-execution-contract';
import { captureWorkflowLocation } from '@/lib/workflow';
import { mobileDeviceMetadata } from '@/lib/device-identity';
import { apiRequestWithDeadline } from '@/lib/api';
import { tripWorkSchema } from '@/lib/trip-work-schema';
import {
  enqueueTripExecution,
  listTripIntents,
  reviewBlockedTripExecution,
} from '@/offline/trip-outbox';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';
import type { SyncTrigger } from '@/offline/sync-trigger';

export interface QueueTripExecutionInput {
  tripId: string;
  loadId?: string | null;
  stopId?: string | null;
  movementId?: string | null;
  command: MobileTripExecutionCommand;
  snapshotVersion: number;
  captureLocation?: boolean;
}

export function useTripQueue(
  scope: TripOutboxScope | null,
  syncNow: (trigger?: SyncTrigger) => Promise<void>
) {
  const queueTripExecution = useCallback(
    async (input: QueueTripExecutionInput) => {
      if (!scope) throw new Error('Sign in before recording a Trip action.');
      const device = await mobileDeviceMetadata();
      const captureLocation = input.captureLocation ?? false;
      const location = captureLocation
        ? (await captureWorkflowLocation()) ?? null
        : null;
      await enqueueTripExecution(scope, {
        ...input,
        deviceId: device.id,
        clientTimestamp: new Date().toISOString(),
        captureLocation,
        location,
      });
      void syncNow('store-change');
    },
    [scope, syncNow]
  );
  const reviewTripExecution = useCallback(
    async (intentId: string) => {
      if (!scope) throw new Error('Sign in before reviewing a Trip action.');
      const intent = (await listTripIntents(scope)).find((row) => row.id === intentId);
      if (!intent) throw new Error('The saved Trip action is no longer available.');
      // Direct network read: a cached snapshot is not authority to replace a
      // terminal CAS generation. Offline review therefore fails closed.
      const work = await apiRequestWithDeadline(
        '/api/mobile/v1/work',
        tripWorkSchema,
        { cache: 'no-store' }
      );
      const freshTrip = work.trips.find((trip) => trip.id === intent.tripId) ?? null;
      const device = await mobileDeviceMetadata();
      const location = intent.captureLocation
        ? (await captureWorkflowLocation()) ?? null
        : null;
      const result = await reviewBlockedTripExecution(scope, {
        intentId,
        freshTrip,
        deviceId: device.id,
        clientTimestamp: new Date().toISOString(),
        location,
        reviewSource: 'network-no-store',
      });
      void syncNow('store-change');
      return result;
    },
    [scope, syncNow]
  );
  return { queueTripExecution, reviewTripExecution };
}
