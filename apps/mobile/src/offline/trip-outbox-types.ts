import type { OfflineCommandStatus } from '@/inspection/store-types';
import type {
  MobileTripExecutionCommand,
  MobileTripExecutionReceipt,
} from '@billingclerk/shared/mobile/trip-execution-contract';

export interface TripOutboxScope {
  userId: string;
  orgId: string;
}

export interface TripExecutionIntent {
  workflowCapability?: "driver-workflow-v2";
  id: string;
  dedupeKey: string;
  tripId: string;
  loadId: string | null;
  stopId: string | null;
  movementId: string | null;
  command: MobileTripExecutionCommand;
  requestId: string;
  expectedVersion: number;
  deviceId: string;
  clientTimestamp: string;
  /** Captured at enqueue, never at replay. */
  location: {
    lat: number;
    lng: number;
    accuracy: number | null;
  } | null;
  captureLocation: boolean;
  status: OfflineCommandStatus;
  attempts: number;
  refusalAttempts: number;
  nextAttemptAt: string | null;
  errorCode: string | null;
  error: string | null;
  reason: string | null;
  detail: unknown;
  blockedAuthenticationKey: string | null;
  /** WHO was signed in when the 401 landed, so a DIFFERENT driver signing in on
   *  the same phone cannot revive it. Null on rows written before this column
   *  existed — `shouldResumeBlockedRow` documents why that stays resumable. */
  blockedUserId: string | null;
  receipt: MobileTripExecutionReceipt | null;
  /** A terminal generation retired after an explicit fresh-plan review. */
  supersededAt: string | null;
  /** The replacement generation, or null when the reviewed action was obsolete. */
  supersededById: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TripExecutionOutbox {
  version: 1;
  intents: Record<string, TripExecutionIntent>;
}
