import "server-only";

import type { Prisma } from "@prisma/client";
import { analyzeTripCapacity } from "./capacity";
import { planDriverDayTrip } from "./builder-plan";
import {
  builderCandidate,
  isBuilderCandidateEligible,
  readDriverDayBuilderRows,
  driverDayBounds,
} from "./builder-data";
import type { TripBuilderQuery } from "./contract";
import { readTripResourceConflicts } from "./resource-availability";
import type { TripBuilderCandidatesResponse } from "./types";

export async function readTripBuilderCandidates(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: TripBuilderQuery
): Promise<TripBuilderCandidatesResponse | null> {
  const [driver, day] = await Promise.all([
    tx.driver.findFirst({
      where: { id: query.driverId, orgId },
      select: {
        id: true,
        name: true,
        status: true,
        availabilityStatus: true,
        truckId: true,
        trailerId: true,
      },
    }),
    readDriverDayBuilderRows(tx, orgId, query.driverId, query.pickupDate),
  ]);
  if (!driver) return null;
  const eligibleRows = day.rows.filter((row) =>
    isBuilderCandidateEligible(row, day.settledLoadIds)
  );
  const plan = planDriverDayTrip(eligibleRows.map((row) => ({
    ...row,
    vehicles: row.assignedVehicles.map(({ id }) => ({ id })),
  })));
  const stopIds = new Map(plan.stops.map((stop) => [stop.key, stop.key]));
  const trailerId = query.trailerId ?? driver.trailerId;
  const trailer = trailerId
    ? await tx.trailer.findFirst({
        where: { id: trailerId, orgId, archivedAt: null },
        select: { nominalVehicleCapacity: true },
      })
    : null;
  const capacity = analyzeTripCapacity(
    plan.stops.map((stop) => ({ id: stop.key, sequence: stop.sequence })),
    plan.movements.map((movement, index) => ({
      id: `preview-${index}`,
      vehicleId: movement.vehicleId,
      pickupStopId: stopIds.get(movement.pickupStopKey)!,
      deliveryStopId: stopIds.get(movement.deliveryStopKey)!,
      capacityUnits: movement.capacityUnits,
      removedAt: null,
    })),
    trailer?.nominalVehicleCapacity ?? null
  );
  const timeline = new Map(capacity.timeline.map((point) => [point.stopId, point]));
  const movementByPickup = new Map<string, number>();
  const movementByDelivery = new Map<string, number>();
  for (const movement of plan.movements) {
    movementByPickup.set(
      movement.pickupStopKey,
      (movementByPickup.get(movement.pickupStopKey) ?? 0) + 1
    );
    movementByDelivery.set(
      movement.deliveryStopKey,
      (movementByDelivery.get(movement.deliveryStopKey) ?? 0) + 1
    );
  }
  const bounds = driverDayBounds(query.pickupDate);
  const selection = {
    driverId: query.driverId,
    truckId: query.truckId ?? driver.truckId,
    trailerId,
  };
  const resourceConflicts = await readTripResourceConflicts(
    tx,
    orgId,
    selection,
    { plannedStartAt: bounds.start, plannedEndAt: bounds.endInclusive }
  );
  return {
    driver,
    pickupDate: query.pickupDate,
    loads: day.rows.map((row) => builderCandidate(row, day.settledLoadIds)),
    eligibleLoadIds: eligibleRows.map(({ id }) => id),
    preview: {
      stops: plan.stops.map((stop) => ({
        key: stop.key,
        sequence: stop.sequence,
        purpose: stop.purpose,
        name: stop.name,
        address: stop.address,
        city: stop.city,
        state: stop.state,
        pickupCount: movementByPickup.get(stop.key) ?? 0,
        deliveryCount: movementByDelivery.get(stop.key) ?? 0,
        onboardAfter: timeline.get(stop.key)?.onboardAfter ?? 0,
      })),
      loadCount: eligibleRows.length,
      vehicleCount: plan.movements.length,
      capacity,
    },
    resourceConflicts,
  };
}
