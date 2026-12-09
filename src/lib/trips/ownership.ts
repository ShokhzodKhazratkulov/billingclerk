import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";

export interface ActiveTripOwner {
  tripId: string;
  tripNumber: string;
  status: string;
}

/**
 * The cross-table execution-owner mutex shared by direct dispatch and Trip
 * membership. A database index cannot span Load.driverId and TripLoad, so this
 * lock is the serialization boundary that makes the invariant enforceable.
 */
export async function takeLoadOwnerLock(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string
): Promise<void> {
  await takeAdvisoryXactLock(tx, `${orgId}:load-owner:${loadId}`);
}

/** Read only after takeLoadOwnerLock; callers decide whether their write conflicts. */
export async function readActiveTripOwner(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string
): Promise<ActiveTripOwner | null> {
  const membership = await tx.tripLoad.findFirst({
    where: { orgId, loadId, removedAt: null },
    select: {
      trip: { select: { id: true, tripNumber: true, status: true } },
    },
  });
  return membership
    ? {
        tripId: membership.trip.id,
        tripNumber: membership.trip.tripNumber,
        status: membership.trip.status,
      }
    : null;
}
