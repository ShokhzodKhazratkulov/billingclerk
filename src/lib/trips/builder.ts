import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { lockOrderThenLoadTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import { takeLoadOwnerLock } from "./ownership";
import { analyzeTripCapacity } from "./capacity";
import { planDriverDayTrip } from "./builder-plan";
import {
  builderCandidateReason,
  driverDayBounds,
  readDriverDayBuilderRows,
} from "./builder-data";
import type { TripBuilderCreateInput } from "./contract";
import {
  beginCreateTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripWriteFailure,
  type TripWriteResult,
} from "./command-store";
import { validateTripResources } from "./resource-validation";
import { TripScenarioPlanError } from "./scenario-plan";
import {
  previewTripScenario,
  TripScenarioSourceError,
} from "./scenario-server";
import { allocateTripNumber } from "./trip-number";
import {
  attachPreparedTripPlanningCandidates,
  prepareTripPlanningCandidateSelections,
} from "./planning-candidate-attach";

function candidateFailure(code: ReturnType<typeof builderCandidateReason>): TripWriteFailure {
  if (code === "already_in_trip") {
    return { ok: false, code: "load_in_another_trip", message: "A selected load already belongs to another Trip." };
  }
  if (code === "workflow_started") {
    return { ok: false, code: "direct_workflow_started", message: "A selected load's direct workflow has already started." };
  }
  if (code === "load_not_pending") {
    return { ok: false, code: "direct_workflow_started", message: "A selected load is no longer Pending." };
  }
  if (code === "already_settled") {
    return { ok: false, code: "load_settled", message: "A selected load is already part of driver payroll." };
  }
  if (code === "vehicle_identity_missing" || code === "vehicle_manifest_incomplete") {
    return {
      ok: false,
      code: "vehicle_identity_missing",
      message: code === "vehicle_identity_missing"
        ? "A selected load has no active Vehicle record."
        : "A selected load's active Vehicle manifest is incomplete.",
    };
  }
  return {
    ok: false,
    code: "driver_day_changed",
    message: "This driver-day changed. Refresh the proposal before building the Trip.",
  };
}

export function reviewedScenarioFailure(error: unknown): TripWriteFailure | null {
  if (
    !(error instanceof TripScenarioSourceError) &&
    !(error instanceof TripScenarioPlanError)
  ) {
    return null;
  }
  return {
    ok: false,
    code: "driver_day_changed",
    message: "This Trip scenario changed after review. Refresh it before building.",
  };
}

/** Atomically turn the server-revalidated driver-day proposal into a Trip. */
export async function buildDriverDayTrip(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: TripBuilderCreateInput
): Promise<TripWriteResult> {
  const { requestId, ...businessInput } = input;
  const command = await beginCreateTripCommand(tx, {
    orgId: actor.orgId,
    requestId,
    payload: { mode: "driver_day", ...businessInput },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  for (const loadId of [...input.loadIds].sort()) {
    await takeLoadOwnerLock(tx, actor.orgId, loadId);
  }
  const bounds = driverDayBounds(input.pickupDate);
  const resources = {
    driverId: input.driverId,
    truckId: input.truckId,
    trailerId: input.trailerId,
  };
  const resourceFailure = await validateTripResources(tx, actor.orgId, resources, {
    window: { plannedStartAt: bounds.start, plannedEndAt: bounds.endInclusive },
  });
  if (resourceFailure) return resourceFailure;

  const discovered = await tx.load.findMany({
    where: { orgId: actor.orgId, id: { in: input.loadIds } },
    select: { id: true, orderId: true },
  });
  for (const load of [...discovered].sort((left, right) =>
    (left.orderId ?? left.id).localeCompare(right.orderId ?? right.id) || left.id.localeCompare(right.id)
  )) {
    await lockOrderThenLoadTx(tx, actor.orgId, load.id, load.orderId);
  }

  const day = await readDriverDayBuilderRows(
    tx,
    actor.orgId,
    input.driverId,
    input.pickupDate
  );
  if (input.loadIds.length === 0) {
    return { ok: false, code: "no_eligible_loads", message: "No eligible loads remain on this driver-day." };
  }
  const byId = new Map(day.rows.map((row) => [row.id, row]));
  const selectedRows: typeof day.rows = [];
  for (const loadId of input.loadIds) {
    const row = byId.get(loadId);
    if (!row) return candidateFailure("cancelled_or_delivered");
    const reason = builderCandidateReason(row, day.settledLoadIds);
    if (reason !== "eligible_move_to_trip") return candidateFailure(reason);
    selectedRows.push(row);
  }
  let reviewedScenario: Awaited<ReturnType<typeof previewTripScenario>>;
  try {
    reviewedScenario = await previewTripScenario(tx, actor.orgId, {
      driverId: input.driverId,
      pickupDate: input.pickupDate,
      truckId: input.truckId,
      trailerId: input.trailerId,
      loadIds: input.loadIds,
      candidates: [],
    }, { userId: actor.userId });
  } catch (error) {
    const failure = reviewedScenarioFailure(error);
    if (failure) return failure;
    throw error;
  }
  if (reviewedScenario.bookedCommitFingerprint !== input.bookedCommitFingerprint) {
    return {
      ok: false,
      code: "driver_day_changed",
      message: "This Trip scenario changed after review. Refresh it before building.",
    };
  }
  if (
    reviewedScenario.plan.capacity.capacityStatus === "invalid" ||
    reviewedScenario.plan.capacity.capacityStatus === "exceeded"
  ) {
    return {
      ok: false,
      code: "invalid_movement_order",
      message: reviewedScenario.plan.capacity.issues[0]?.message ??
        "The reviewed freight exceeds the confirmed trailer capacity.",
    };
  }

  const plan = planDriverDayTrip(selectedRows.map((row) => ({
    ...row,
    vehicles: row.assignedVehicles.map(({ id }) => ({ id })),
  })));
  const stopIdByKey = new Map(plan.stops.map((stop) => [stop.key, randomUUID()]));
  const integrity = analyzeTripCapacity(
    plan.stops.map((stop) => ({ id: stopIdByKey.get(stop.key)!, sequence: stop.sequence })),
    plan.movements.map((movement, index) => ({
      id: `planned-${index}`,
      vehicleId: movement.vehicleId,
      pickupStopId: stopIdByKey.get(movement.pickupStopKey)!,
      deliveryStopId: stopIdByKey.get(movement.deliveryStopKey)!,
      capacityUnits: movement.capacityUnits,
      removedAt: null,
    })),
    reviewedScenario.resources.nominalVehicleCapacity
  );
  if (integrity.capacityStatus === "invalid" || integrity.capacityStatus === "exceeded") {
    return {
      ok: false,
      code: "invalid_movement_order",
      message: integrity.issues[0]?.message ?? "The generated movement plan is invalid.",
    };
  }

  const driver = await tx.driver.findFirst({
    where: { id: input.driverId, orgId: actor.orgId, status: "Active" },
    select: { name: true },
  });
  if (!driver) return { ok: false, code: "driver_not_found", message: "That driver is not active." };

  const preparedCandidates = await prepareTripPlanningCandidateSelections(
    tx,
    actor.orgId,
    input.candidateSelections
  );
  if (!preparedCandidates.ok) return preparedCandidates;

  // Keep the counter allocation immediately before Trip.insert. AppConfig is
  // global and its counter-row lock is held until the transaction completes.
  const tripNumber = await allocateTripNumber(tx, actor.orgId);
  const tripId = randomUUID();
  const trip = await tx.trip.create({
    data: {
      id: tripId,
      orgId: actor.orgId,
      tripNumber,
      name: input.name ?? `${driver.name} · ${input.pickupDate}`,
      dispatcherUserId: actor.userId,
      ...resources,
      plannedStartAt: bounds.start,
      plannedEndAt: bounds.endInclusive,
    },
    select: { id: true, tripNumber: true, status: true, version: true },
  });
  const membershipIdByLoad = new Map(
    selectedRows.map((load) => [load.id, randomUUID()] as const)
  );
  await tx.tripLoad.createMany({
    data: selectedRows.map((load) => ({
      id: membershipIdByLoad.get(load.id)!,
      orgId: actor.orgId,
      tripId,
      loadId: load.id,
      addedByUserId: actor.userId,
    })),
  });
  await tx.tripStop.createMany({
    data: plan.stops.map((stop) => ({
      id: stopIdByKey.get(stop.key)!,
      orgId: actor.orgId,
      tripId,
      sequence: stop.sequence,
      locationType: stop.locationType,
      purpose: stop.purpose,
      name: stop.name,
      address: stop.address,
      city: stop.city,
      state: stop.state,
      latitude: stop.latitude,
      longitude: stop.longitude,
    })),
  });
  await tx.vehicleMovement.createMany({
    data: plan.movements.map((movement) => ({
      id: randomUUID(),
      orgId: actor.orgId,
      tripId,
      tripLoadId: membershipIdByLoad.get(movement.loadId)!,
      loadId: movement.loadId,
      vehicleId: movement.vehicleId,
      pickupStopId: stopIdByKey.get(movement.pickupStopKey)!,
      deliveryStopId: stopIdByKey.get(movement.deliveryStopKey)!,
      capacityUnits: movement.capacityUnits,
    })),
  });
  const receipt = {
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    status: trip.status,
    version: trip.version,
    effect: "created" as const,
  };
  await attachPreparedTripPlanningCandidates(tx, actor, {
    tripId,
    tripRequestId: requestId,
    route: "/api/trips/builder",
    prepared: preparedCandidates,
  });
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId,
    command: "create",
    actorUserId: actor.userId,
    expectedVersion: null,
    payloadHash: command.payloadHash,
    receipt,
  });
  await logActionCritical(actor, {
    action: "trip.driver_day.build",
    entityType: "Trip",
    entityId: tripId,
    changes: {
      after: {
        tripNumber,
        pickupDate: input.pickupDate,
        driverId: input.driverId,
        truckId: input.truckId,
        trailerId: input.trailerId,
        loadIds: selectedRows.map(({ id }) => id),
        stopCount: plan.stops.length,
        movementCount: plan.movements.length,
        planningCandidateIds: preparedCandidates.selections.map(({ id }) => id),
      },
    },
    route: "/api/trips/builder",
  }, tx);
  return { ok: true, receipt };
}
