import "server-only";

import type { Prisma } from "@prisma/client";
import { analyzeTripCapacity } from "./capacity";
import {
  planTripAssignmentRecommendations,
  type TripAssignmentCandidateFacts,
} from "./assignment-recommendation-plan";
import type { TripAssignmentRecommendationsResponse } from "./assignment-recommendation-contract";
import { tripResourceOverlapWhere } from "./resource-availability";
import { readTripSettingsTx } from "./settings";
import { ACTIVE_TRIP_STATUSES, type CompensationBasis, type TripStopStatus } from "./vocabulary";

export class TripAssignmentRecommendationError extends Error {
  constructor(readonly code: "not_found" | "stale" | "not_planning") {
    super(
      code === "not_found"
        ? "Trip not found."
        : code === "stale"
          ? "This Trip changed while recommendations were loading."
          : "Assignment recommendations are available while a Trip is Planning."
    );
    this.name = "TripAssignmentRecommendationError";
  }
}

export async function readTripAssignmentRecommendationsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expectedVersion: number,
  now = new Date()
): Promise<TripAssignmentRecommendationsResponse> {
  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId },
    select: {
      id: true,
      version: true,
      status: true,
      plannedStartAt: true,
      plannedEndAt: true,
      plannedMiles: true,
      createdAt: true,
      stops: {
        select: { id: true, sequence: true, status: true },
      },
      movements: {
        where: { removedAt: null },
        select: {
          id: true,
          vehicleId: true,
          pickupStopId: true,
          deliveryStopId: true,
          capacityUnits: true,
          removedAt: true,
        },
      },
    },
  });
  if (!trip) throw new TripAssignmentRecommendationError("not_found");
  if (trip.version !== expectedVersion) throw new TripAssignmentRecommendationError("stale");
  if (trip.status !== "Planning") throw new TripAssignmentRecommendationError("not_planning");

  const [drivers, settings] = await Promise.all([
    tx.driver.findMany({
      where: { orgId, status: "Active" },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        availabilityStatus: true,
        truck: {
          select: { id: true, unitNumber: true, status: true, archivedAt: true },
        },
        trailer: {
          select: {
            id: true,
            unitNumber: true,
            status: true,
            archivedAt: true,
            nominalVehicleCapacity: true,
          },
        },
      },
    }),
    readTripSettingsTx(tx, orgId),
  ]);
  const driverIds = drivers.map(({ id }) => id);
  const truckIds = drivers.flatMap(({ truck }) => truck && !truck.archivedAt ? [truck.id] : []);
  const trailerIds = drivers.flatMap(({ trailer }) => trailer && !trailer.archivedAt ? [trailer.id] : []);
  const asOf = trip.plannedStartAt ?? trip.createdAt;
  const [overlaps, policies] = await Promise.all([
    drivers.length === 0
      ? Promise.resolve([])
      : tx.trip.findMany({
          where: {
            orgId,
            status: { in: [...ACTIVE_TRIP_STATUSES] },
            // prisma-not-ok: Trip.id is non-nullable; current Trip is intentionally excluded.
            id: { not: trip.id },
            AND: [
              {
                OR: [
                  { driverId: { in: driverIds } },
                  ...(truckIds.length > 0 ? [{ truckId: { in: truckIds } }] : []),
                  ...(trailerIds.length > 0 ? [{ trailerId: { in: trailerIds } }] : []),
                ],
              },
              tripResourceOverlapWhere({
                plannedStartAt: trip.plannedStartAt,
                plannedEndAt: trip.plannedEndAt,
              }),
            ],
          },
          select: { driverId: true, truckId: true, trailerId: true },
        }),
    !settings.driverPayEnabled || driverIds.length === 0
      ? Promise.resolve([])
      : tx.driverCompensationPolicy.findMany({
          where: {
            orgId,
            driverId: { in: driverIds },
            executionScope: "Trip",
            effectiveFrom: { lte: asOf },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
          },
          orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
          select: { driverId: true, basis: true },
        }),
  ]);
  const payBasisByDriver = new Map<string, CompensationBasis>();
  for (const policy of policies) {
    if (!payBasisByDriver.has(policy.driverId)) {
      payBasisByDriver.set(policy.driverId, policy.basis as CompensationBasis);
    }
  }
  const capacity = analyzeTripCapacity(
    trip.stops.map((stop) => ({
      id: stop.id,
      sequence: stop.sequence,
      status: stop.status as TripStopStatus,
    })),
    trip.movements,
    null
  );
  const facts: TripAssignmentCandidateFacts[] = drivers.map((driver) => {
    const truck = driver.truck && !driver.truck.archivedAt
      ? { id: driver.truck.id, label: driver.truck.unitNumber, status: driver.truck.status }
      : null;
    const trailer = driver.trailer && !driver.trailer.archivedAt
      ? {
          id: driver.trailer.id,
          label: driver.trailer.unitNumber,
          status: driver.trailer.status,
          nominalVehicleCapacity: driver.trailer.nominalVehicleCapacity,
        }
      : null;
    return {
      driverId: driver.id,
      driverName: driver.name,
      availabilityStatus: driver.availabilityStatus,
      truck,
      trailer,
      driverOverlap: overlaps.some(({ driverId }) => driverId === driver.id),
      truckOverlap: truck != null && overlaps.some(({ truckId }) => truckId === truck.id),
      trailerOverlap: trailer != null && overlaps.some(({ trailerId }) => trailerId === trailer.id),
      payBasis: payBasisByDriver.get(driver.id) ?? null,
    };
  });
  return {
    tripId: trip.id,
    tripVersion: trip.version,
    generatedAt: now.toISOString(),
    requiredPeakCapacity: capacity.peakOnboard,
    driverLocationCoverage: "unavailable",
    recommendations: planTripAssignmentRecommendations({
      requiredPeakCapacity: capacity.peakOnboard,
      driverPayEnabled: settings.driverPayEnabled,
      plannedMiles: trip.plannedMiles,
      candidates: facts,
    }),
  };
}
