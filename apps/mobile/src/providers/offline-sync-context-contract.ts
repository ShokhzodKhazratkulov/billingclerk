import type { DriverWorkflowCommand } from '@/domain/types';
import type { CodReportIntentPayload, DriverIntent, ExpenseClaimIntentPayload } from '@/offline/driver-outbox-types';
import type { SyncTrigger } from '@/offline/sync-trigger';
import type { TripExecutionIntent } from '@/offline/trip-outbox-types';
import type { SyncQueueFailure } from '@/offline/sync-isolation';
import type { useOfflineQueueSummary } from './use-offline-queue-summary';
import type { QueueTripExecutionInput, useTripQueue } from './use-trip-queue';

export interface OfflineSyncContextValue {
  loadSummaries: ReturnType<typeof useOfflineQueueSummary>['loadSummaries'];
  loadIntents: Record<string, DriverIntent[]>;
  pendingIntents: DriverIntent[];
  tripIntents: Record<string, TripExecutionIntent[]>;
  syncFailures: SyncQueueFailure[];
  retryNow: (loadId?: string) => Promise<void>;
  retryTripNow: (tripId?: string) => Promise<void>;
  syncNow: (trigger?: SyncTrigger) => Promise<void>;
  runWorkspaceSwitch: (changeWorkspace: () => Promise<void>) => Promise<void>;
  queueWorkflow: (
    loadId: string,
    command: DriverWorkflowCommand,
    options?: { vin?: string; vehicleId?: string; captureLocation?: boolean }
  ) => Promise<void>;
  queueVehicleMissing: (
    loadId: string,
    vehicleId: string,
    summary: string
  ) => Promise<void>;
  queueDelayReport: (loadId: string, reason: string | null) => Promise<void>;
  queueCodReport: (
    loadId: string,
    report: Omit<CodReportIntentPayload, 'tripScope'>,
    tripScope?: CodReportIntentPayload['tripScope']
  ) => Promise<void>;
  queueExpenseClaim: (
    loadId: string | null,
    filingKey: string,
    claim: ExpenseClaimIntentPayload
  ) => Promise<void>;
  queueTripExecution: (input: QueueTripExecutionInput) => Promise<void>;
  reviewTripExecution: ReturnType<typeof useTripQueue>['reviewTripExecution'];
}
