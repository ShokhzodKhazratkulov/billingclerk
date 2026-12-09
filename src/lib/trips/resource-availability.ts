import "server-only";

import type { Prisma } from "@prisma/client";
import { ACTIVE_TRIP_STATUSES } from "./vocabulary";
import type { TripResourceConflict } from "./types";
import type { TripResourceSelection } from "./resource-validation";

export interface TripResourceWindow {
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
}

export function tripResourceOverlapWhere(window: TripResourceWindow): Prisma.TripWhereInput {
  const { plannedStartAt: start, plannedEndAt: end } = window;
  // An undated or open-ended reservation cannot be proven non-overlapping, so
  // fail closed against every active reservation for the same resource.
  if (!start || !end) return {};
  return {
    OR: [
      { plannedStartAt: null },
      {
        plannedStartAt: { lte: end },
        OR: [{ plannedEndAt: null }, { plannedEndAt: { gte: start } }],
      },
    ],
  };
}

export async function readTripResourceConflicts(
  tx: Prisma.TransactionClient,
  orgId: string,
  selection: TripResourceSelection,
  window: TripResourceWindow,
  excludeTripId: string | null = null
): Promise<TripResourceConflict[]> {
  const resourceFilters: Prisma.TripWhereInput[] = [];
  if (selection.driverId) resourceFilters.push({ driverId: selection.driverId });
  if (selection.truckId) resourceFilters.push({ truckId: selection.truckId });
  if (selection.trailerId) resourceFilters.push({ trailerId: selection.trailerId });
  if (resourceFilters.length === 0) return [];

  const [driver, overlappingTrips, equipmentOwners] = await Promise.all([
    selection.driverId
      ? tx.driver.findFirst({
          where: { id: selection.driverId, orgId },
          select: { availabilityStatus: true },
        })
      : null,
    tx.trip.findMany({
      where: {
        orgId,
        status: { in: [...ACTIVE_TRIP_STATUSES] },
        // prisma-not-ok: Trip.id is non-nullable; excluding the Trip being amended is intentional.
        ...(excludeTripId ? { id: { not: excludeTripId } } : {}),
        AND: [{ OR: resourceFilters }, tripResourceOverlapWhere(window)],
      },
      select: {
        id: true,
        tripNumber: true,
        driverId: true,
        truckId: true,
        trailerId: true,
      },
      orderBy: [{ plannedStartAt: "asc" }, { tripNumber: "asc" }],
    }),
    selection.truckId || selection.trailerId
      ? tx.driver.findMany({
          where: {
            orgId,
            status: "Active",
            // prisma-not-ok: Driver.id is non-nullable; exclude the selected driver from other owners.
            ...(selection.driverId ? { id: { not: selection.driverId } } : {}),
            OR: [
              ...(selection.truckId ? [{ truckId: selection.truckId }] : []),
              ...(selection.trailerId ? [{ trailerId: selection.trailerId }] : []),
            ],
          },
          select: { id: true, name: true, truckId: true, trailerId: true },
        })
      : [],
  ]);

  const conflicts: TripResourceConflict[] = [];
  if (selection.driverId && driver?.availabilityStatus === "OffDuty") {
    conflicts.push({
      resource: "driver",
      code: "off_duty",
      message: "This driver is marked off duty. Change availability or choose another driver.",
    });
  }
  for (const trip of overlappingTrips) {
    for (const [resource, selected, actual] of [
      ["driver", selection.driverId, trip.driverId],
      ["truck", selection.truckId, trip.truckId],
      ["trailer", selection.trailerId, trip.trailerId],
    ] as const) {
      if (!selected || selected !== actual) continue;
      conflicts.push({
        resource,
        code: "trip_overlap",
        message: `${resource[0].toUpperCase()}${resource.slice(1)} is already reserved on ${trip.tripNumber}.`,
        tripId: trip.id,
        tripNumber: trip.tripNumber,
      });
    }
  }
  for (const owner of equipmentOwners) {
    if (selection.truckId && owner.truckId === selection.truckId) {
      conflicts.push({
        resource: "truck",
        code: "assigned_to_other_driver",
        message: `This truck is assigned to ${owner.name}.`,
      });
    }
    if (selection.trailerId && owner.trailerId === selection.trailerId) {
      conflicts.push({
        resource: "trailer",
        code: "assigned_to_other_driver",
        message: `This trailer is assigned to ${owner.name}.`,
      });
    }
  }
  return conflicts;
}
