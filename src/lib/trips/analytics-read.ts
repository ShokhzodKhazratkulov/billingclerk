import "server-only";

import type { Prisma } from "@prisma/client";
import type { TripListQuery } from "./contract";
import {
  summarizeTripAnalytics,
  TripAnalyticsDataError,
  type TripAnalyticsSummary,
} from "./analytics";
import { tripWhere } from "./read";

export const TRIP_ANALYTICS_ROW_CAP = 5_000;

export class TripAnalyticsScopeError extends Error {
  constructor() {
    super(`Trip analytics is limited to ${TRIP_ANALYTICS_ROW_CAP.toLocaleString("en-US")} Trips. Add a date filter.`);
    this.name = "TripAnalyticsScopeError";
  }
}

const analyticsSelect = {
  id: true,
  status: true,
  settledOnSettlementId: true,
  truck: { select: { id: true, unitNumber: true } },
  trailer: { select: { id: true, unitNumber: true } },
  tripLoads: {
    where: { removedAt: null },
    select: {
      load: {
        select: {
          id: true,
          vehicleCount: true,
          compensation: {
            select: {
              allocatedGrossCents: true,
              allocationStatus: true,
            },
          },
        },
      },
    },
  },
  movements: {
    where: { removedAt: null },
    select: { loadId: true, vehicleId: true },
  },
  stops: {
    select: {
      purpose: true,
      appointmentStart: true,
      appointmentEnd: true,
      actualArrivalAt: true,
      actualDepartureAt: true,
    },
  },
  compensations: {
    where: { status: "Confirmed" },
    orderBy: { confirmedAt: "desc" as const },
    take: 2,
    select: {
      grossBasisCents: true,
      driverPayCents: true,
      contributionCents: true,
    },
  },
} satisfies Prisma.TripSelect;

type AnalyticsTripRow = Prisma.TripGetPayload<{ select: typeof analyticsSelect }>;

function source(row: AnalyticsTripRow) {
  if (row.compensations.length > 1) {
    throw new TripAnalyticsDataError(`Trip ${row.id} has more than one Confirmed compensation`);
  }
  return {
    id: row.id,
    status: row.status,
    settledOnSettlementId: row.settledOnSettlementId,
    truck: row.truck ? { id: row.truck.id, label: row.truck.unitNumber } : null,
    trailer: row.trailer ? { id: row.trailer.id, label: row.trailer.unitNumber } : null,
    loads: row.tripLoads.map(({ load }) => ({
      id: load.id,
      vehicleCount: load.vehicleCount,
      compensation: load.compensation,
    })),
    movements: row.movements,
    stops: row.stops,
    confirmedCompensation: row.compensations[0] ?? null,
  };
}

export async function readTripAnalyticsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  filters: TripListQuery = {}
): Promise<TripAnalyticsSummary> {
  const rows = await tx.trip.findMany({
    where: tripWhere(orgId, filters),
    orderBy: [{ plannedStartAt: "asc" }, { tripNumber: "asc" }],
    take: TRIP_ANALYTICS_ROW_CAP + 1,
    select: analyticsSelect,
  });
  if (rows.length > TRIP_ANALYTICS_ROW_CAP) throw new TripAnalyticsScopeError();
  return summarizeTripAnalytics(rows.map(source));
}
