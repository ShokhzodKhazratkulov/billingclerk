import "server-only";

import type { Prisma } from "@prisma/client";

const ACTIVE_ALERT_STATUSES = ["New", "Viewed"] as const;

/**
 * Terminalize active alert snapshots and release the partial unique watch/load
 * slot. With no `current` value every active alert is stale (rule disable or
 * replacement); otherwise only snapshots that differ from the freshly read
 * watch, Trip, or complete opportunity-source fingerprint are expired.
 */
export async function expireStaleTripOpportunityAlertsTx(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    watchId: string;
    now: Date;
    current?: {
      watchVersion: number;
      tripVersion: number;
      sourceFingerprint: string;
    };
  }
): Promise<number> {
  const result = await tx.tripOpportunityAlert.updateMany({
    where: {
      orgId: input.orgId,
      watchId: input.watchId,
      status: { in: [...ACTIVE_ALERT_STATUSES] },
      ...(input.current
        ? {
            OR: [
              // prisma-not-ok: watchVersion is required and non-nullable.
              { watchVersion: { not: input.current.watchVersion } },
              // prisma-not-ok: tripVersion is required and non-nullable.
              { tripVersion: { not: input.current.tripVersion } },
              // prisma-not-ok: sourceFingerprint is required and non-nullable.
              { sourceFingerprint: { not: input.current.sourceFingerprint } },
            ],
          }
        : {}),
    },
    data: {
      status: "Expired",
      expiredAt: input.now,
      statusChangedByUserId: null,
      version: { increment: 1 },
    },
  });
  return result.count;
}
