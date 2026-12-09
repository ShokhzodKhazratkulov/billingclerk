import "server-only";

import type { Prisma } from "@prisma/client";
import { addDaysUTC, startOfDayUTC } from "@/lib/date-utils";
import { EARNING_KINDS } from "@/lib/settlement-kinds";
import { capacityPlanDigest, type PinnedCapacityOverride } from "./capacity-override";
import { evaluateTripReadiness } from "./readiness";
import { readTripResourceConflicts } from "./resource-availability";
import type {
  CapacityOverrideInput,
  PtiReadiness,
  TripReadinessInput,
  TripReadinessSnapshot,
} from "./types";
import type { MovementStatus, TripStopStatus } from "./vocabulary";
import { readTripSettingsTx } from "./settings";

const ACTIVE_SETTLEMENT_STATUSES = ["Draft", "Finalized", "Paid"] as const;

const readinessInclude = {
  driver: { select: { id: true, status: true } },
  truck: { select: { id: true, status: true, archivedAt: true } },
  trailer: {
    select: {
      id: true,
      status: true,
      archivedAt: true,
      nominalVehicleCapacity: true,
    },
  },
  stops: {
    select: { id: true, sequence: true, status: true },
    orderBy: { sequence: "asc" as const },
  },
  movements: {
    where: { removedAt: null },
    select: {
      id: true,
      vehicleId: true,
      pickupStopId: true,
      deliveryStopId: true,
      capacityUnits: true,
      status: true,
      removedAt: true,
    },
  },
  tripLoads: {
    where: { removedAt: null },
    select: {
      loadId: true,
      load: {
        select: {
          settledOnSettlementId: true,
          driverWorkflow: { select: { state: true } },
          assignedVehicles: {
            where: { voidedAt: null },
            select: { id: true },
          },
        },
      },
    },
  },
  planningCandidates: {
    where: { status: "Active" },
    select: { id: true },
  },
} satisfies Prisma.TripInclude;

type ReadinessTrip = Prisma.TripGetPayload<{ include: typeof readinessInclude }>;

async function readPtiState(
  tx: Prisma.TransactionClient,
  orgId: string,
  trip: ReadinessTrip
): Promise<PtiReadiness> {
  const dayStart = trip.plannedStartAt ? startOfDayUTC(trip.plannedStartAt) : null;
  const dayEnd = dayStart ? addDaysUTC(dayStart, 1) : null;
  const inspections = await tx.ptiInspection.findMany({
    where: {
      orgId,
      status: "Completed",
      OR: [
        { tripId: trip.id },
        ...(trip.driverId && dayStart && dayEnd
          ? [{
              driverId: trip.driverId,
              shiftDate: { gte: dayStart, lt: dayEnd },
              ...(trip.truckId ? { truckId: trip.truckId } : {}),
            }]
          : []),
      ],
    },
    select: {
      id: true,
      defects: {
        where: { severity: "OutOfService", status: "Open" },
        select: { id: true },
      },
    },
  });
  if (inspections.length === 0) return { state: "not-recorded" };
  const defectIds = inspections.flatMap(({ defects }) => defects.map(({ id }) => id));
  return defectIds.length > 0 ? { state: "blocked", defectIds } : { state: "clear" };
}

/**
 * Re-read the complete Planning → Ready decision substrate from one tenant.
 *
 * `capacityOverride` is the override being ACCEPTED (Ready, no digest) or the
 * one already pinned to a plan (Release, digest present). A pinned override is
 * replayed into the evaluator only while its digest still matches the plan
 * recomputed here; otherwise it is dropped, capacity re-blocks, and
 * `capacityOverrideStale` says why.
 */
export async function readTripReadiness(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  capacityOverride: CapacityOverrideInput | PinnedCapacityOverride | null = null
): Promise<TripReadinessSnapshot | null> {
  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId },
    include: readinessInclude,
  });
  if (!trip) return null;
  const activeLoadIds = trip.tripLoads.map(({ loadId }) => loadId);
  const [earningRows, otherMemberships, pti, resourceConflicts, settings] = await Promise.all([
    activeLoadIds.length
      ? tx.settlementLine.findMany({
          where: {
            orgId,
            loadId: { in: activeLoadIds },
            kind: { in: [...EARNING_KINDS] },
            settlement: { status: { in: [...ACTIVE_SETTLEMENT_STATUSES] } },
          },
          select: { loadId: true },
          distinct: ["loadId"],
        })
      : [],
    activeLoadIds.length
      ? tx.tripLoad.findMany({
          where: {
            orgId,
            loadId: { in: activeLoadIds },
            // prisma-not-ok: TripLoad.tripId is non-nullable; excluding this Trip is intentional.
            tripId: { not: tripId },
            removedAt: null,
          },
          select: { loadId: true },
        })
      : [],
    readPtiState(tx, orgId, trip),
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
    readTripSettingsTx(tx, orgId),
  ]);
  const settledLoadIds = new Set(
    trip.tripLoads.flatMap(({ loadId, load }) =>
      load.settledOnSettlementId ? [loadId] : []
    )
  );
  for (const { loadId } of earningRows) if (loadId) settledLoadIds.add(loadId);

  const readinessInput: TripReadinessInput = {
    activeLoadIds,
    activePlanningCandidateIds: trip.planningCandidates.map(({ id }) => id),
    activeVehicleIds: trip.tripLoads.flatMap(({ load }) =>
      load.assignedVehicles.map(({ id }) => id)
    ),
    stops: trip.stops.map((stop) => ({
      id: stop.id,
      sequence: stop.sequence,
      status: stop.status as TripStopStatus,
    })),
    movements: trip.movements.map((movement) => ({
      id: movement.id,
      vehicleId: movement.vehicleId,
      pickupStopId: movement.pickupStopId,
      deliveryStopId: movement.deliveryStopId,
      capacityUnits: movement.capacityUnits,
      status: movement.status as MovementStatus,
      removedAt: movement.removedAt,
    })),
    driver: {
      id: trip.driverId,
      active: trip.driver ? trip.driver.status === "Active" : null,
    },
    truck: {
      id: trip.truckId,
      active: trip.truck
        ? trip.truck.status === "Active" && trip.truck.archivedAt == null
        : null,
    },
    trailer: {
      id: trip.trailerId,
      active: trip.trailer
        ? trip.trailer.status === "Active" && trip.trailer.archivedAt == null
        : null,
      nominalVehicleCapacity: trip.trailer?.nominalVehicleCapacity ?? null,
    },
    resourceConflicts,
    capacityOverrideRoles: settings.capacityOverrideRoles,
    requirePtiForRelease: settings.requirePtiForRelease,
    settledLoadIds: [...settledLoadIds],
    otherActiveTripLoadIds: otherMemberships.map(({ loadId }) => loadId),
    startedDirectWorkflowLoadIds: trip.tripLoads.flatMap(({ loadId, load }) =>
      load.driverWorkflow && load.driverWorkflow.state !== "Assigned" ? [loadId] : []
    ),
    pti,
    capacityOverride: null,
  };
  const planDigest = capacityPlanDigest(readinessInput);
  const retiredByPlanChange =
    capacityOverride != null &&
    "planDigest" in capacityOverride &&
    capacityOverride.planDigest !== planDigest;
  // The override still travels to the evaluator when it is retired, so the
  // evaluator can name the plan change instead of blaming the approver's role.
  const result = evaluateTripReadiness({
    ...readinessInput,
    capacityOverride,
    capacityOverrideRetired: retiredByPlanChange ? "plan_changed" : null,
  });
  return {
    ...result,
    capacityPlanDigest: planDigest,
    // Derived from the one authoritative disposition so they cannot disagree.
    capacityOverrideStale: result.capacityOverride === "plan_changed",
    capacityOverrideUnauthorized: result.capacityOverride === "role_not_permitted",
  };
}
