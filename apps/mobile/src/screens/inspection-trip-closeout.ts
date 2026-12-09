import type { MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import type { InspectionSubject } from '@/domain/trip-inspection-subject';
import type { DriverIntent } from '@/offline/driver-outbox-types';
import type { QueueTripExecutionInput } from '@/providers/use-trip-queue';

type CloseoutResult =
  | { kind: 'none' }
  | { kind: 'cod'; scope: NonNullable<InspectionSubject['identity']['tripScope']> }
  | { kind: 'queued'; message: string }
  | { kind: 'failed'; message: string };

/** Bridges signed evidence to the Trip outbox without making inspection sync an executor. */
export async function closeOutTripInspection(input: {
  outcomeStatus: string;
  subject: InspectionSubject;
  trip: MobileTripWorkTrip | null;
  loadIntents: readonly DriverIntent[];
  queueTripExecution: (input: QueueTripExecutionInput) => Promise<void>;
}): Promise<CloseoutResult> {
  const scope = input.subject.identity.tripScope;
  if (
    !scope ||
    !input.trip ||
    !['completed', 'queued'].includes(input.outcomeStatus)
  ) {
    return { kind: 'none' };
  }
  const queuedCod = input.loadIntents.some(
    (intent) =>
      intent.loadId === input.subject.identity.loadId &&
      intent.payload.kind === 'cod-report' &&
      intent.supersededAt === null &&
      intent.status !== 'done'
  );
  if (
    input.subject.identity.phase === 'Delivery' &&
    input.subject.cod.required &&
    !input.subject.cod.hasCollection &&
    !queuedCod
  ) {
    return { kind: 'cod', scope };
  }
  try {
    await input.queueTripExecution({
      tripId: scope.tripId,
      loadId: input.subject.identity.loadId,
      movementId: scope.movementId,
      command:
        input.subject.identity.phase === 'Pickup'
          ? 'pickup_movement'
          : 'deliver_movement',
      snapshotVersion: input.trip.version,
    });
    return {
      kind: 'queued',
      message: `${input.subject.identity.phase} evidence is saved. The Trip will advance automatically when every required item reaches the office.`,
    };
  } catch (cause) {
    return {
      kind: 'failed',
      message: `The inspection is saved, but the Trip action could not be queued. ${
        cause instanceof Error
          ? cause.message
          : 'Return to the stop and try again.'
      }`,
    };
  }
}

export function inspectionSyncMessage(summary: {
  offline: boolean;
  blocked: number;
  needsAttention: number;
  pending: number;
}): string {
  if (summary.offline) {
    return 'Offline. Every item is saved on this device and queued for reconnection.';
  }
  if (summary.blocked > 0) {
    return `${summary.blocked} command${summary.blocked === 1 ? '' : 's'} need attention before sync can finish.`;
  }
  if (summary.needsAttention > 0) {
    return `The server refused ${summary.needsAttention} command${summary.needsAttention === 1 ? '' : 's'}. It will retry, and the load may need something from you first.`;
  }
  return summary.pending > 0
    ? `${summary.pending} command${summary.pending === 1 ? '' : 's'} remain queued for retry.`
    : 'Evidence is synced and durable.';
}
