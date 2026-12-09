import { pendingTripInspectionMovementKeys } from '@/inspection/repository';
import { listDriverIntents } from '@/offline/driver-outbox';
import { syncTripOutbox } from '@/offline/trip-outbox-sync';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';

/** Cross-store evidence gates for the server-owned Trip executor. */
export async function syncTripCommandQueue(
  scope: TripOutboxScope,
  authenticationKey: string | null
) {
  const [inspectionKeys, driverIntents] = await Promise.all([
    pendingTripInspectionMovementKeys(),
    listDriverIntents(),
  ]);
  const pendingCodLoadIds = new Set(
    driverIntents
      .filter(
        (intent) =>
          intent.payload.kind === 'cod-report' &&
          intent.supersededAt === null &&
          intent.status !== 'done' &&
          intent.loadId !== null
      )
      .map((intent) => intent.loadId as string)
  );
  return syncTripOutbox({
    scope,
    authenticationKey,
    gates: {
      pendingInspectionMovementKeys: inspectionKeys,
      pendingCodLoadIds,
    },
  });
}
