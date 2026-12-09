import "server-only";

import type { Prisma } from "@prisma/client";
import { addDaysUTC } from "@/lib/date-utils";
import type { TripPilotSummary } from "./pilot-contract";

export const TRIP_PILOT_DAYS = 28;
export const TRIP_PILOT_MIN_MEDIAN_LOADS = 3;
export const TRIP_PILOT_MIN_ADOPTION = 0.5;

interface PilotMeasurements {
  medianLoadsPerTrip: number | null;
  multiLoadDriverDays: number;
  tripDriverDays: number;
  tripBoardUserDays: number;
  dispatchWeekUserDays: number;
}

export function evaluateTripPilotGate(input: {
  windowStart: Date | null;
  now: Date;
  measurements: PilotMeasurements;
}): TripPilotSummary {
  if (!input.windowStart) {
    return {
      status: "not_started",
      windowStart: null,
      windowEnd: null,
      observedThrough: null,
      daysObserved: 0,
      medianLoadsPerTrip: null,
      adoption: null,
      multiLoadDriverDays: 0,
      tripDriverDays: 0,
      tripBoardUserDays: 0,
      dispatchWeekUserDays: 0,
      revertedToWeekBoard: false,
      failures: ["no_usage"],
    };
  }
  const windowEnd = addDaysUTC(input.windowStart, TRIP_PILOT_DAYS);
  const observedThrough = input.now < windowEnd ? input.now : windowEnd;
  const elapsedMs = Math.max(0, observedThrough.getTime() - input.windowStart.getTime());
  const daysObserved = Math.min(TRIP_PILOT_DAYS, Math.floor(elapsedMs / 86_400_000) + 1);
  const adoption = input.measurements.multiLoadDriverDays === 0
    ? null
    : input.measurements.tripDriverDays / input.measurements.multiLoadDriverDays;
  const revertedToWeekBoard =
    input.measurements.dispatchWeekUserDays > input.measurements.tripBoardUserDays;
  const failures: TripPilotSummary["failures"] = [];
  if (input.measurements.medianLoadsPerTrip == null) failures.push("no_usage");
  else if (input.measurements.medianLoadsPerTrip < TRIP_PILOT_MIN_MEDIAN_LOADS) {
    failures.push("median_loads");
  }
  if (adoption == null) {
    if (!failures.includes("no_usage")) failures.push("no_usage");
  } else if (adoption < TRIP_PILOT_MIN_ADOPTION) {
    failures.push("adoption");
  }
  if (revertedToWeekBoard) failures.push("week_board_reversion");
  const mature = input.now >= windowEnd;
  return {
    status: mature ? (failures.length === 0 ? "pass" : "abort") : "collecting",
    windowStart: input.windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    observedThrough: observedThrough.toISOString(),
    daysObserved,
    medianLoadsPerTrip: input.measurements.medianLoadsPerTrip,
    adoption,
    multiLoadDriverDays: input.measurements.multiLoadDriverDays,
    tripDriverDays: input.measurements.tripDriverDays,
    tripBoardUserDays: input.measurements.tripBoardUserDays,
    dispatchWeekUserDays: input.measurements.dispatchWeekUserDays,
    revertedToWeekBoard,
    failures,
  };
}

export async function readTripPilotSummary(
  tx: Prisma.TransactionClient,
  orgId: string,
  now = new Date()
): Promise<TripPilotSummary> {
  const firstUse = await tx.tripPilotEvent.findFirst({
    where: { orgId, surface: "TripBoard" },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  if (!firstUse) {
    return evaluateTripPilotGate({
      windowStart: null,
      now,
      measurements: {
        medianLoadsPerTrip: null,
        multiLoadDriverDays: 0,
        tripDriverDays: 0,
        tripBoardUserDays: 0,
        dispatchWeekUserDays: 0,
      },
    });
  }
  const windowStart = firstUse.createdAt;
  const windowEnd = addDaysUTC(windowStart, TRIP_PILOT_DAYS);
  const observedThrough = now < windowEnd ? now : windowEnd;
  // PostgreSQL stores these timestamps at millisecond precision. While the
  // pilot is collecting, make the current millisecond inclusive so the event
  // that starts the window is immediately visible. Once mature, preserve the
  // exact half-open 28-day window [windowStart, windowEnd).
  const measurementEndExclusive = now < windowEnd
    ? new Date(observedThrough.getTime() + 1)
    : windowEnd;
  const [medianRows, adoptionRows, surfaceRows] = await Promise.all([
    tx.$queryRaw<Array<{ value: number | null }>>`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY counts.n)::float8 AS value
      FROM (
        SELECT tl."tripId", count(*)::int AS n
        FROM "TripLoad" tl
        JOIN "Trip" t ON t."orgId" = tl."orgId" AND t.id = tl."tripId"
        WHERE tl."orgId" = ${orgId}
          AND tl."removedAt" IS NULL
          AND t.status <> 'Cancelled'
          AND t."createdAt" >= ${windowStart}
          AND t."createdAt" < ${measurementEndExclusive}
        GROUP BY tl."tripId"
      ) counts`,
    tx.$queryRaw<Array<{ total: number; adopted: number }>>`
      WITH driver_days AS (
        SELECT l."driverId", date_trunc('day', l."pickupDate") AS pickup_day,
               count(*)::int AS load_count,
               bool_or(EXISTS (
                 SELECT 1
                 FROM "TripLoad" tl
                 JOIN "Trip" t ON t."orgId" = tl."orgId" AND t.id = tl."tripId"
                 WHERE tl."orgId" = ${orgId}
                   AND tl."loadId" = l.id
                   AND tl."removedAt" IS NULL
                   AND t.status <> 'Cancelled'
                   AND t."createdAt" >= ${windowStart}
                   AND t."createdAt" < ${measurementEndExclusive}
               )) AS has_trip
        FROM "Load" l
        WHERE l."orgId" = ${orgId}
          AND l."driverId" IS NOT NULL
          AND l."pickupDate" >= ${windowStart}
          AND l."pickupDate" < ${measurementEndExclusive}
          AND l.status <> 'Cancelled'
        GROUP BY l."driverId", date_trunc('day', l."pickupDate")
        HAVING count(*) >= 2
      )
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE has_trip)::int AS adopted
      FROM driver_days`,
    tx.tripPilotEvent.groupBy({
      by: ["surface"],
      where: { orgId, createdAt: { gte: windowStart, lt: measurementEndExclusive } },
      _count: { _all: true },
    }),
  ]);
  const surfaceCount = new Map(surfaceRows.map((row) => [row.surface, row._count._all]));
  const adoption = adoptionRows[0] ?? { total: 0, adopted: 0 };
  return evaluateTripPilotGate({
    windowStart,
    now,
    measurements: {
      medianLoadsPerTrip: medianRows[0]?.value ?? null,
      multiLoadDriverDays: adoption.total,
      tripDriverDays: adoption.adopted,
      tripBoardUserDays: surfaceCount.get("TripBoard") ?? 0,
      dispatchWeekUserDays: surfaceCount.get("DispatchWeek") ?? 0,
    },
  });
}
