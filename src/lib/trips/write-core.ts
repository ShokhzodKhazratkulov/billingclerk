import "server-only";

import type { Prisma } from "@prisma/client";
import type { TripMutationReceipt, TripWriteFailure } from "./command-store";
import type { TripStatus } from "./vocabulary";

export interface PlanningTripRow {
  id: string;
  tripNumber: string;
  status: string;
  version: number;
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
}

export type TripCommandRow = PlanningTripRow;

export async function readTripCommandRow(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string
): Promise<TripCommandRow | null> {
  return tx.trip.findFirst({
    where: { id: tripId, orgId },
    select: {
      id: true,
      tripNumber: true,
      status: true,
      version: true,
      driverId: true,
      truckId: true,
      trailerId: true,
      plannedStartAt: true,
      plannedEndAt: true,
    },
  });
}

export async function readPlanningTrip(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expectedVersion: number
): Promise<PlanningTripRow | TripWriteFailure> {
  const trip = await readTripCommandRow(tx, orgId, tripId);
  if (!trip) {
    return { ok: false, code: "trip_not_found", message: "Trip not found." };
  }
  if (trip.version !== expectedVersion) {
    return {
      ok: false,
      code: "stale_version",
      message: "This Trip changed in another session. Refresh and try again.",
      currentVersion: trip.version,
    };
  }
  if (trip.status !== "Planning") {
    return {
      ok: false,
      code: "trip_not_planning",
      message: "Only a Planning Trip can be changed here.",
    };
  }
  return trip;
}

export function checkTripVersion(
  trip: TripCommandRow | null,
  expectedVersion: number
): TripWriteFailure | null {
  if (!trip) return { ok: false, code: "trip_not_found", message: "Trip not found." };
  if (trip.version !== expectedVersion) {
    return {
      ok: false,
      code: "stale_version",
      message: "This Trip changed in another session. Refresh and try again.",
      currentVersion: trip.version,
    };
  }
  return null;
}

export function isTripWriteFailure(
  value: PlanningTripRow | TripWriteFailure
): value is TripWriteFailure {
  return "ok" in value && value.ok === false;
}

/** One-statement optimistic version claim. The caller already holds the trip lock. */
export async function claimPlanningTripVersion(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expectedVersion: number,
  patch: Prisma.TripUncheckedUpdateManyInput = {}
): Promise<number | null> {
  const claimed = await tx.trip.updateMany({
    where: { id: tripId, orgId, status: "Planning", version: expectedVersion },
    data: { ...patch, version: { increment: 1 } },
  });
  return claimed.count === 1 ? expectedVersion + 1 : null;
}

/** One-statement status+version claim. All refusals must be decided before this write. */
export async function claimTripVersion(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expectedVersion: number,
  allowedStatuses: readonly TripStatus[],
  patch: Prisma.TripUncheckedUpdateManyInput = {}
): Promise<number | null> {
  const claimed = await tx.trip.updateMany({
    where: {
      id: tripId,
      orgId,
      status: { in: [...allowedStatuses] },
      version: expectedVersion,
    },
    data: { ...patch, version: { increment: 1 } },
  });
  return claimed.count === 1 ? expectedVersion + 1 : null;
}

export function receiptFor(
  trip: PlanningTripRow,
  version: number,
  effect: TripMutationReceipt["effect"],
  subjectId?: string
): TripMutationReceipt {
  return {
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    status: effect === "cancelled" ? "Cancelled" : trip.status,
    version,
    effect,
    ...(subjectId ? { subjectId } : {}),
  };
}

export function receiptForStatus(
  trip: TripCommandRow,
  version: number,
  status: TripStatus,
  effect: TripMutationReceipt["effect"],
  subjectId?: string
): TripMutationReceipt {
  return {
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    status,
    version,
    effect,
    ...(subjectId ? { subjectId } : {}),
  };
}

export function staleAfterClaim(currentVersion: number): TripWriteFailure {
  return {
    ok: false,
    code: "stale_version",
    message: "This Trip changed in another session. Refresh and try again.",
    currentVersion,
  };
}
