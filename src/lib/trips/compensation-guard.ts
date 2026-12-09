import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import type { TripWriteFailure } from "./command-store";

export class TripCompensationSourceFrozenError extends Error {
  constructor(readonly compensationId: string) {
    super("This load's Trip gross is frozen by confirmed driver pay. Void that pay record before changing gross.");
    this.name = "TripCompensationSourceFrozenError";
  }
}

export async function takeTripCompensationSourceLocks(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadIds: readonly string[]
): Promise<void> {
  for (const loadId of [...new Set(loadIds)].sort()) {
    await takeAdvisoryXactLock(tx, `trip-comp-source:${orgId}:${loadId}`);
  }
}

/** Serialize a LoadCompensation gross rewrite against Trip pay confirmation. */
export async function assertTripCompensationGrossEditableTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  nextAllocatedGrossCents: number
): Promise<void> {
  await takeTripCompensationSourceLocks(tx, orgId, [loadId]);
  const frozen = await tx.tripCompensationLoad.findFirst({
    where: { orgId, loadId, voidedAt: null },
    select: { tripCompensationId: true, allocatedGrossCentsAtConfirm: true },
  });
  if (frozen && frozen.allocatedGrossCentsAtConfirm !== nextAllocatedGrossCents) {
    throw new TripCompensationSourceFrozenError(frozen.tripCompensationId);
  }
}

function frozenFailure(compensationId: string): TripWriteFailure {
  return {
    ok: false,
    code: "load_compensation_frozen",
    message: "This load belongs to confirmed Trip pay. Void that pay record before changing Trip membership.",
    details: { compensationId },
  };
}

/**
 * Confirmed Trip pay freezes the exact active load set. The child tombstone is
 * the canonical active signal and is protected by a partial unique index.
 */
export async function tripCompensationMembershipFailure(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  tripId?: string
): Promise<TripWriteFailure | null> {
  const frozen = await tx.tripCompensationLoad.findFirst({
    where: {
      orgId,
      loadId,
      voidedAt: null,
      ...(tripId ? { compensation: { tripId, status: "Confirmed" } } : {}),
    },
    select: { tripCompensationId: true },
  });
  return frozen ? frozenFailure(frozen.tripCompensationId) : null;
}
