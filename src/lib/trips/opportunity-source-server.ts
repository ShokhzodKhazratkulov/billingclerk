import "server-only";

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { addDaysUTC, parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import { tripGrossCents } from "./economics";
import type {
  TripOpportunityBlockerCode,
  TripOpportunityReason,
} from "./opportunity-contract";
import type { TripOpportunityLoadSource } from "./opportunity-ranker";
import { readTripResourceConflicts } from "./resource-availability";
import {
  readTripRouteSourceTx,
  routableTripRoutePoints,
  type TripRouteSource,
} from "./route-plan-server";
import type { RoutableTripRoutePoint } from "./route-plan";
import { EARNING_KINDS } from "@/lib/settlement-kinds";

export const TRIP_OPPORTUNITY_POOL_LIMIT = 200;
export const TRIP_OPPORTUNITY_EXACT_LIMIT = 5;
const ACTIVE_SETTLEMENT_STATUSES = ["Draft", "Finalized", "Paid"] as const;

const opportunityLoadSelect = {
  id: true,
  loadNumber: true,
  customerName: true,
  origin: true,
  originAddress: true,
  originLat: true,
  originLng: true,
  destination: true,
  destinationAddress: true,
  destLat: true,
  destLng: true,
  status: true,
  vehicleCount: true,
  driverId: true,
  pickupDate: true,
  promisedDeliveryDate: true,
  settledOnSettlementId: true,
  compensation: {
    select: {
      allocatedGrossCents: true,
      allocationStatus: true,
    },
  },
  driverWorkflow: { select: { state: true } },
  assignedVehicles: {
    where: { voidedAt: null },
    orderBy: [{ position: "asc" as const }, { id: "asc" as const }],
    select: { id: true },
  },
} satisfies Prisma.LoadSelect;

type OpportunityLoadRow = Prisma.LoadGetPayload<{
  select: typeof opportunityLoadSelect;
}>;

const tripResourceSelect = {
  id: true,
  version: true,
  status: true,
  driverId: true,
  truckId: true,
  trailerId: true,
  plannedStartAt: true,
  plannedEndAt: true,
  settledOnSettlementId: true,
  driver: {
    select: { id: true, status: true, availabilityStatus: true },
  },
  truck: {
    select: { id: true, status: true, archivedAt: true },
  },
  trailer: {
    select: {
      id: true,
      status: true,
      archivedAt: true,
      nominalVehicleCapacity: true,
    },
  },
} satisfies Prisma.TripSelect;

type TripResourceRow = Prisma.TripGetPayload<{ select: typeof tripResourceSelect }>;

export interface TripOpportunitySource {
  tripId: string;
  tripVersion: number;
  route: TripRouteSource;
  routablePoints: RoutableTripRoutePoint[] | null;
  tripStartDay: string | null;
  tripEndDay: string | null;
  loads: TripOpportunityLoadSource[];
  blockers: Array<TripOpportunityReason<TripOpportunityBlockerCode>>;
  poolTruncated: boolean;
  sourceFingerprint: string;
}

function blocker(
  code: TripOpportunityBlockerCode,
  message: string
): TripOpportunityReason<TripOpportunityBlockerCode> {
  return { code, message };
}

function grossCents(row: OpportunityLoadRow): number | null {
  if (row.compensation?.allocationStatus !== "Confirmed") return null;
  return tripGrossCents([{
    id: row.id,
    compensation: row.compensation,
  }]);
}

function day(value: Date | null): string | null {
  return value ? toDayStringUTC(value) : null;
}

function loadSource(
  row: OpportunityLoadRow,
  settledLoadIds: ReadonlySet<string>
): TripOpportunityLoadSource {
  return {
    loadId: row.id,
    loadNumber: row.loadNumber,
    customerName: row.customerName,
    origin: row.origin,
    destination: row.destination,
    pickupDate: day(row.pickupDate),
    promisedDeliveryDate: day(row.promisedDeliveryDate),
    vehicleCount: row.vehicleCount,
    billingHref: `/billing?load=${encodeURIComponent(row.id)}`,
    status: row.status,
    driverId: row.driverId,
    workflowState: row.driverWorkflow?.state ?? null,
    settled: row.settledOnSettlementId != null || settledLoadIds.has(row.id),
    originAddress: row.originAddress,
    destinationAddress: row.destinationAddress,
    originLatitude: row.originLat,
    originLongitude: row.originLng,
    destinationLatitude: row.destLat,
    destinationLongitude: row.destLng,
    activeVehicleIds: row.assignedVehicles.map(({ id }) => id),
    grossCents: grossCents(row),
  };
}

function resourceBlockers(
  trip: TripResourceRow,
  route: TripRouteSource,
  routablePoints: RoutableTripRoutePoint[] | null,
  conflictMessages: readonly string[]
): Array<TripOpportunityReason<TripOpportunityBlockerCode>> {
  const blockers: Array<TripOpportunityReason<TripOpportunityBlockerCode>> = [];
  if (trip.status !== "Planning") {
    blockers.push(blocker(
      "trip_not_planning",
      "Available-freight suggestions are limited to Planning Trips; later states require a governed amendment."
    ));
  }
  if (trip.settledOnSettlementId) {
    blockers.push(blocker(
      "trip_already_settled",
      "This Trip already has settlement evidence and cannot accept planning suggestions."
    ));
  }
  if (!trip.plannedStartAt || !trip.plannedEndAt) {
    blockers.push(blocker(
      "trip_window_missing",
      "Set both planned Trip dates before comparing load appointments."
    ));
  }
  if (!routablePoints) {
    blockers.push(blocker(
      "trip_route_incomplete",
      "Every active Trip stop and configured anchor needs verified coordinates."
    ));
  }
  if (route.nominalCapacity == null) {
    blockers.push(blocker(
      "trip_capacity_missing",
      "Assign a trailer with confirmed vehicle capacity before evaluating empty slots."
    ));
  } else if (route.capacity.capacityStatus === "invalid") {
    blockers.push(blocker(
      "trip_capacity_invalid",
      "Correct the current Trip movement plan before evaluating another load."
    ));
  } else if (route.capacity.capacityStatus === "exceeded") {
    blockers.push(blocker(
      "trip_capacity_exceeded",
      "The current Trip already exceeds its confirmed trailer capacity."
    ));
  }
  if (!trip.driverId || !trip.driver) {
    blockers.push(blocker("driver_missing", "Assign an active driver to this Trip."));
  } else if (trip.driver.status !== "Active") {
    blockers.push(blocker("driver_inactive", "The assigned driver is not active."));
  }
  if (!trip.truckId || !trip.truck) {
    blockers.push(blocker("truck_missing", "Assign an active truck to this Trip."));
  } else if (trip.truck.status !== "Active" || trip.truck.archivedAt != null) {
    blockers.push(blocker("truck_inactive", "The assigned truck is unavailable or retired."));
  }
  if (!trip.trailerId || !trip.trailer) {
    blockers.push(blocker("trailer_missing", "Assign an active trailer to this Trip."));
  } else if (trip.trailer.status !== "Active" || trip.trailer.archivedAt != null) {
    blockers.push(blocker("trailer_inactive", "The assigned trailer is unavailable or retired."));
  }
  for (const message of conflictMessages) {
    blockers.push(blocker("resource_conflict", message));
  }
  return blockers;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function sourceFingerprint(input: Omit<TripOpportunitySource, "sourceFingerprint">): string {
  return fingerprint({
    tripId: input.tripId,
    tripVersion: input.tripVersion,
    route: {
      sourceFingerprint: input.route.sourceFingerprint,
      status: input.route.status,
      points: input.route.points,
      allStopIds: input.route.allStopIds,
      movements: [...input.route.movements].sort((left, right) => left.id.localeCompare(right.id)),
      capacity: {
        ...input.route.capacity,
        issues: [...input.route.capacity.issues].sort((left, right) =>
          left.code.localeCompare(right.code) ||
          (left.movementId ?? "").localeCompare(right.movementId ?? "") ||
          (left.stopId ?? "").localeCompare(right.stopId ?? "")
        ),
      },
      nominalCapacity: input.route.nominalCapacity,
      grossCents: input.route.grossCents,
      driverPayEnabled: input.route.driverPayEnabled,
      policy: input.route.policy,
      compensationContext: input.route.compensationContext,
    },
    tripStartDay: input.tripStartDay,
    tripEndDay: input.tripEndDay,
    loads: input.loads,
    blockers: input.blockers,
    poolTruncated: input.poolTruncated,
  });
}

async function readOpportunityPoolTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripStartDay: string,
  tripEndDay: string
): Promise<{ rows: OpportunityLoadRow[]; truncated: boolean }> {
  const start = parseDateDayStrict(tripStartDay);
  const end = parseDateDayStrict(tripEndDay);
  if (!start || !end) throw new Error("Trip opportunity window is not a valid UTC day range");
  const endExclusive = addDaysUTC(end, 1);
  const earningKinds = Prisma.join([...EARNING_KINDS]);
  const settlementStatuses = Prisma.join([...ACTIVE_SETTLEMENT_STATUSES]);
  const ids = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT load."id"
    FROM "Load" load
    WHERE load."orgId" = ${orgId}
      AND load."status" = 'Pending'
      AND load."driverId" IS NULL
      AND load."settledOnSettlementId" IS NULL
      AND load."pickupDate" >= ${start}
      AND load."pickupDate" < ${endExclusive}
      AND load."promisedDeliveryDate" IS NOT NULL
      AND load."promisedDeliveryDate" < ${endExclusive}
      AND load."promisedDeliveryDate" >= load."pickupDate"
      AND load."originLat" BETWEEN -90 AND 90
      AND load."originLng" BETWEEN -180 AND 180
      AND load."destLat" BETWEEN -90 AND 90
      AND load."destLng" BETWEEN -180 AND 180
      AND load."vehicleCount" > 0
      AND (
        SELECT COUNT(*)::int
        FROM "Vehicle" vehicle
        WHERE vehicle."orgId" = load."orgId"
          AND vehicle."assignedLoadId" = load."id"
          AND vehicle."voidedAt" IS NULL
      ) = load."vehicleCount"
      AND NOT EXISTS (
        SELECT 1
        FROM "TripLoad" membership
        WHERE membership."orgId" = load."orgId"
          AND membership."loadId" = load."id"
          AND membership."removedAt" IS NULL
      )
      AND NOT EXISTS (
        SELECT 1
        FROM "Vehicle" vehicle
        INNER JOIN "VehicleMovement" movement
          ON movement."orgId" = vehicle."orgId"
          AND movement."vehicleId" = vehicle."id"
          AND movement."removedAt" IS NULL
        WHERE vehicle."orgId" = load."orgId"
          AND vehicle."assignedLoadId" = load."id"
      )
      AND NOT EXISTS (
        SELECT 1
        FROM "LoadWorkflow" workflow
        WHERE workflow."orgId" = load."orgId"
          AND workflow."loadId" = load."id"
          AND workflow."state" <> 'Assigned'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM "SettlementLine" line
        INNER JOIN "Settlement" settlement
          ON settlement."id" = line."settlementId"
          AND settlement."orgId" = line."orgId"
        WHERE line."orgId" = load."orgId"
          AND line."loadId" = load."id"
          AND line."kind" IN (${earningKinds})
          AND settlement."status" IN (${settlementStatuses})
      )
    ORDER BY load."pickupDate" ASC, load."createdAt" ASC, load."id" ASC
    LIMIT ${TRIP_OPPORTUNITY_POOL_LIMIT + 1}
  `);
  const selectedIds = ids
    .slice(0, TRIP_OPPORTUNITY_POOL_LIMIT)
    .map(({ id }) => id);
  if (selectedIds.length === 0) {
    return { rows: [], truncated: false };
  }
  const hydrated = await tx.load.findMany({
    where: { orgId, id: { in: selectedIds } },
    select: opportunityLoadSelect,
  });
  const rowsById = new Map(hydrated.map((row) => [row.id, row]));
  const rows = selectedIds.map((id) => {
    const row = rowsById.get(id);
    if (!row) throw new Error("Trip opportunity candidate changed during source hydration");
    return row;
  });
  return {
    rows,
    truncated: ids.length > TRIP_OPPORTUNITY_POOL_LIMIT,
  };
}

/** Read one tenant's complete opportunity decision substrate atomically. */
export async function readTripOpportunitySourceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expectedVersion: number
): Promise<TripOpportunitySource | null> {
  const [route, trip] = await Promise.all([
    readTripRouteSourceTx(tx, orgId, tripId, expectedVersion),
    tx.trip.findFirst({
      where: { id: tripId, orgId },
      select: tripResourceSelect,
    }),
  ]);
  if (!route || !trip) return null;
  const tripStartDay = day(trip.plannedStartAt);
  const tripEndDay = day(trip.plannedEndAt);
  const [pool, conflicts] = await Promise.all([
    tripStartDay && tripEndDay
      ? readOpportunityPoolTx(tx, orgId, tripStartDay, tripEndDay)
      : Promise.resolve({ rows: [], truncated: false }),
    readTripResourceConflicts(
      tx,
      orgId,
      {
        driverId: trip.driverId,
        truckId: trip.truckId,
        trailerId: trip.trailerId,
      },
      {
        plannedStartAt: trip.plannedStartAt,
        plannedEndAt: trip.plannedEndAt,
      },
      trip.id
    ),
  ]);
  const routable = routableTripRoutePoints(route);
  const routablePoints = "points" in routable ? routable.points : null;
  const blockers = resourceBlockers(
    trip,
    route,
    routablePoints,
    conflicts.map(({ message }) => message).sort()
  );
  const noSettledLoads = new Set<string>();
  const sourceWithoutFingerprint: Omit<TripOpportunitySource, "sourceFingerprint"> = {
    tripId: trip.id,
    tripVersion: trip.version,
    route,
    routablePoints,
    tripStartDay,
    tripEndDay,
    loads: pool.rows.map((row) => loadSource(row, noSettledLoads)),
    blockers,
    poolTruncated: pool.truncated,
  };
  return {
    ...sourceWithoutFingerprint,
    sourceFingerprint: sourceFingerprint(sourceWithoutFingerprint),
  };
}
