import "server-only";

import type { Prisma } from "@prisma/client";
import type { TripOpportunityWatchResultCode } from "./opportunity-watch-contract";

export const TRIP_OPPORTUNITY_WATCH_DUE_LIMIT = 10;
export const TRIP_OPPORTUNITY_ALERT_EXPIRY_LIMIT = 100;

export interface DueTripOpportunityWatch {
  id: string;
  tripId: string;
  version: number;
  cadenceMinutes: number;
}

/** Advisory due-page; the guarded update in claim is the authority. */
export function findDueTripOpportunityWatchesTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  limit = TRIP_OPPORTUNITY_WATCH_DUE_LIMIT
): Promise<DueTripOpportunityWatch[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) {
    throw new RangeError("Trip opportunity watch due limit must be between 1 and 25.");
  }
  return tx.tripOpportunityWatch.findMany({
    where: { orgId, enabled: true, nextRunAt: { lte: now } },
    select: { id: true, tripId: true, version: true, cadenceMinutes: true },
    orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
    take: limit,
  });
}

/**
 * Atomic lease claim. The explicit NULL branch is required: SQL `<` does not
 * match a never-leased NULL row (DEFECT_LOG C-1).
 */
export async function claimTripOpportunityWatchTx(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    watchId: string;
    expectedVersion: number;
    now: Date;
    leaseUntil: Date;
    leaseOwner: string;
  }
): Promise<boolean> {
  const claimed = await tx.tripOpportunityWatch.updateMany({
    where: {
      id: input.watchId,
      orgId: input.orgId,
      version: input.expectedVersion,
      enabled: true,
      nextRunAt: { lte: input.now },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: input.now } }],
    },
    data: { leaseUntil: input.leaseUntil, leaseOwner: input.leaseOwner },
  });
  return claimed.count === 1;
}

export function advanceTripOpportunityWatch(
  now: Date,
  cadenceMinutes: number
): Date {
  if (!Number.isSafeInteger(cadenceMinutes) || cadenceMinutes < 15 || cadenceMinutes > 1_440) {
    throw new RangeError("Trip opportunity watch cadence is invalid.");
  }
  return new Date(now.getTime() + cadenceMinutes * 60_000);
}

const FAILURE_CODES = new Set<TripOpportunityWatchResultCode>([
  "source_invalid",
  "provider_unavailable",
  "rate_limited",
]);

/** Guarded settle; a stale worker cannot overwrite its successor's cursor. */
export async function settleTripOpportunityWatchTx(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    watchId: string;
    expectedVersion: number;
    leaseOwner: string;
    now: Date;
    nextRunAt: Date;
    resultCode: TripOpportunityWatchResultCode;
    alertCount: number;
  }
): Promise<boolean> {
  if (!Number.isSafeInteger(input.alertCount) || input.alertCount < 0 || input.alertCount > 5) {
    throw new RangeError("Trip opportunity alert count must be between 0 and 5.");
  }
  const settled = await tx.tripOpportunityWatch.updateMany({
    where: {
      id: input.watchId,
      orgId: input.orgId,
      version: input.expectedVersion,
      enabled: true,
      leaseOwner: input.leaseOwner,
    },
    data: {
      nextRunAt: input.nextRunAt,
      lastRunAt: input.now,
      lastRunResultCode: input.resultCode,
      lastAlertCount: input.alertCount,
      ...(FAILURE_CODES.has(input.resultCode)
        ? { consecutiveFailures: { increment: 1 } }
        : { consecutiveFailures: 0 }),
      leaseUntil: null,
      leaseOwner: null,
    },
  });
  return settled.count === 1;
}

/** Terminal planning-state transition: disable under the exact held lease. */
export async function disableClaimedTripOpportunityWatchTx(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    watchId: string;
    expectedVersion: number;
    leaseOwner: string;
    systemUserId: string;
    now: Date;
  }
): Promise<boolean> {
  const disabled = await tx.tripOpportunityWatch.updateMany({
    where: {
      id: input.watchId,
      orgId: input.orgId,
      version: input.expectedVersion,
      enabled: true,
      leaseOwner: input.leaseOwner,
    },
    data: {
      enabled: false,
      disabledAt: input.now,
      lastRunAt: input.now,
      lastRunResultCode: "trip_unavailable",
      lastAlertCount: 0,
      consecutiveFailures: 0,
      updatedByUserId: input.systemUserId,
      version: { increment: 1 },
      leaseUntil: null,
      leaseOwner: null,
    },
  });
  return disabled.count === 1;
}

/** Bounded state transition that releases the partial active-alert unique. */
export async function expireTripOpportunityAlertsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  limit = TRIP_OPPORTUNITY_ALERT_EXPIRY_LIMIT
): Promise<number> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new RangeError("Trip opportunity alert expiry limit must be between 1 and 500.");
  }
  const due = await tx.tripOpportunityAlert.findMany({
    where: {
      orgId,
      status: { in: ["New", "Viewed"] },
      expiresAt: { lte: now },
    },
    select: { id: true },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: limit,
  });
  if (due.length === 0) return 0;
  const expired = await tx.tripOpportunityAlert.updateMany({
    where: {
      orgId,
      id: { in: due.map(({ id }) => id) },
      status: { in: ["New", "Viewed"] },
      expiresAt: { lte: now },
    },
    data: {
      status: "Expired",
      expiredAt: now,
      statusChangedByUserId: null,
      version: { increment: 1 },
    },
  });
  return expired.count;
}
