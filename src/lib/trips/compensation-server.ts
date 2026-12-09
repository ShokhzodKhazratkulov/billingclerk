import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { MoneyError } from "@/lib/money";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import {
  beginTripCommand,
  idempotencyCollision,
  storeTripCommand,
  type TripMutationReceipt,
  type TripWriteFailure,
  type TripWriteResult,
} from "./command-store";
import { takeTripCompensationSourceLocks } from "./compensation-guard";
import type {
  TripCompensationConfirmInput,
  TripCompensationPreview,
  TripCompensationVoidInput,
} from "./compensation-contract";
import {
  resolveTripCompensationPolicyTx,
  takeTripCompensationPolicyLock,
  tripCompensationPolicyView,
} from "./compensation-policy-server";
import { TripCompensationError, calculateTripCompensation } from "./compensation";
import { calculateTripEconomics } from "./economics";

const tripSourceSelect = {
  id: true,
  tripNumber: true,
  status: true,
  version: true,
  driverId: true,
  completedAt: true,
  actualMiles: true,
  settledOnSettlementId: true,
  tripLoads: {
    where: { removedAt: null },
    orderBy: { addedAt: "asc" as const },
    select: {
      loadId: true,
      load: {
        select: {
          id: true,
          loadNumber: true,
          compensation: {
            select: { allocatedGrossCents: true, allocationStatus: true },
          },
        },
      },
    },
  },
  movements: {
    where: { removedAt: null },
    select: { vehicleId: true },
  },
  stops: {
    // prisma-not-ok: TripStop.status is NOT NULL; cancelled history is intentionally excluded.
    where: { status: { not: "Cancelled" } },
    select: { id: true },
  },
  compensations: {
    // prisma-not-ok: TripCompensation.status is NOT NULL; only active rows belong in the preview.
    where: { status: { not: "Voided" } },
    orderBy: { createdAt: "desc" as const },
    take: 1,
    select: {
      id: true,
      status: true,
      driverPayCents: true,
      confirmedAt: true,
    },
  },
} satisfies Prisma.TripSelect;

type TripSourceRow = Prisma.TripGetPayload<{ select: typeof tripSourceSelect }>;

export type TripCompensationReadFailureCode =
  | "trip_not_found"
  | "trip_driver_missing"
  | "trip_not_completed"
  | "trip_compensation_policy_not_found"
  | "trip_compensation_mileage_missing"
  | "trip_compensation_manual_pay_missing"
  | "trip_compensation_source_invalid";

export class TripCompensationReadError extends Error {
  constructor(
    readonly code: TripCompensationReadFailureCode,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "TripCompensationReadError";
  }
}

interface CompensationContext {
  trip: TripSourceRow;
  preview: TripCompensationPreview;
}

function writeFailure(
  code: TripWriteFailure["code"],
  message: string,
  details?: Record<string, unknown>
): TripWriteFailure {
  return { ok: false, code, message, ...(details ? { details } : {}) };
}

function readErrorFromCalculation(error: TripCompensationError): TripCompensationReadError {
  switch (error.code) {
    case "policy_not_found":
      return new TripCompensationReadError("trip_compensation_policy_not_found", error.message);
    case "mileage_missing":
      return new TripCompensationReadError("trip_compensation_mileage_missing", error.message);
    case "manual_pay_missing":
      return new TripCompensationReadError("trip_compensation_manual_pay_missing", error.message);
    default:
      return new TripCompensationReadError("trip_compensation_source_invalid", error.message);
  }
}

function failureFromReadError(error: TripCompensationReadError): TripWriteFailure {
  return writeFailure(error.code, error.message, error.details);
}

async function buildCompensationContext(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  manualDriverPayCents?: number | null,
  expectedDriverId?: string,
  expectedLoadIds?: readonly string[]
): Promise<CompensationContext> {
  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId },
    select: tripSourceSelect,
  });
  if (!trip) throw new TripCompensationReadError("trip_not_found", "Trip not found.");
  if (!trip.driverId) {
    throw new TripCompensationReadError(
      "trip_driver_missing",
      "Assign a driver before confirming Trip pay."
    );
  }
  if (expectedDriverId && trip.driverId !== expectedDriverId) {
    throw new TripCompensationReadError(
      "trip_compensation_source_invalid",
      "The Trip driver changed while compensation was being prepared.",
      { expectedDriverId, currentDriverId: trip.driverId }
    );
  }
  if (expectedLoadIds) {
    const current = trip.tripLoads.map(({ loadId }) => loadId).sort();
    const expected = [...expectedLoadIds].sort();
    if (current.length !== expected.length || current.some((id, index) => id !== expected[index])) {
      throw new TripCompensationReadError(
        "trip_compensation_source_invalid",
        "The Trip load set changed while compensation was being prepared.",
        { expectedLoadIds: expected, currentLoadIds: current }
      );
    }
  }
  if (trip.status !== "Completed" || !trip.completedAt) {
    throw new TripCompensationReadError(
      "trip_not_completed",
      "Complete the Trip before confirming driver pay."
    );
  }
  if (trip.tripLoads.length === 0) {
    throw new TripCompensationReadError(
      "trip_compensation_source_invalid",
      "A completed Trip must contain at least one active load."
    );
  }

  let economics;
  try {
    economics = calculateTripEconomics(
      trip.tripLoads.map(({ load }) => ({ id: load.id, compensation: load.compensation }))
    );
  } catch (error) {
    if (error instanceof MoneyError) {
      throw new TripCompensationReadError(
        "trip_compensation_source_invalid",
        error.message,
        { loadIds: trip.tripLoads.map(({ loadId }) => loadId) }
      );
    }
    throw error;
  }
  const policy = await resolveTripCompensationPolicyTx(
    tx,
    orgId,
    trip.driverId,
    trip.completedAt
  );
  let calculation;
  try {
    calculation = calculateTripCompensation(policy?.input ?? null, {
      grossBasisCents: economics.grossCents,
      loadCount: trip.tripLoads.length,
      vehicleCount: new Set(trip.movements.map(({ vehicleId }) => vehicleId)).size,
      mileageBasisMiles: trip.actualMiles,
      stopCount: trip.stops.length,
      manualDriverPayCents,
    });
  } catch (error) {
    if (error instanceof TripCompensationError) throw readErrorFromCalculation(error);
    throw error;
  }
  const active = trip.compensations[0];
  return {
    trip,
    preview: {
      tripId: trip.id,
      tripNumber: trip.tripNumber,
      driverId: trip.driverId,
      completedAt: trip.completedAt.toISOString(),
      policy: policy ? tripCompensationPolicyView(policy.row) : null,
      calculation,
      context: {
        loadCount: trip.tripLoads.length,
        vehicleCount: new Set(trip.movements.map(({ vehicleId }) => vehicleId)).size,
        mileageBasisMiles: trip.actualMiles,
        stopCount: trip.stops.length,
      },
      loads: economics.grossByLoad.map(({ loadId, grossCents }) => ({
        loadId,
        allocatedGrossCents: grossCents,
      })),
      activeCompensation: active
        ? {
            id: active.id,
            status: active.status as "Draft" | "Confirmed",
            driverPayCents: active.driverPayCents,
            confirmedAt: active.confirmedAt?.toISOString() ?? null,
          }
        : null,
    },
  };
}

export async function previewTripCompensationTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  manualDriverPayCents?: number | null
): Promise<TripCompensationPreview> {
  return (await buildCompensationContext(tx, orgId, tripId, manualDriverPayCents)).preview;
}

function receipt(
  trip: TripSourceRow,
  effect: "compensation_confirmed" | "compensation_voided",
  compensationId: string
): TripMutationReceipt {
  return {
    tripId: trip.id,
    tripNumber: trip.tripNumber,
    status: trip.status,
    version: trip.version,
    effect,
    subjectId: compensationId,
  };
}

function confirmationSnapshot(
  preview: TripCompensationPreview,
  confirmedAt: Date
): Prisma.InputJsonObject {
  return {
    version: 1,
    tripId: preview.tripId,
    tripNumber: preview.tripNumber,
    driverId: preview.driverId,
    completedAt: preview.completedAt,
    confirmedAt: confirmedAt.toISOString(),
    policy: preview.policy as unknown as Prisma.InputJsonValue,
    context: preview.context,
    loads: preview.loads,
    calculation: preview.calculation as unknown as Prisma.InputJsonValue,
  };
}

export async function confirmTripCompensationTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripCompensationConfirmInput
): Promise<TripWriteResult> {
  const discovered = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: {
      driverId: true,
      tripLoads: { where: { removedAt: null }, select: { loadId: true } },
    },
  });
  if (!discovered) return writeFailure("trip_not_found", "Trip not found.");
  if (!discovered.driverId) {
    return writeFailure("trip_driver_missing", "Assign a driver before confirming Trip pay.");
  }
  const lockedDrivers = await lockLoadDriverRowsTx(tx, actor.orgId, [discovered.driverId]);
  if (lockedDrivers.length !== 1) {
    return writeFailure("driver_not_found", "The assigned driver no longer exists.");
  }
  const discoveredLoadIds = discovered.tripLoads.map(({ loadId }) => loadId);
  await takeTripCompensationSourceLocks(tx, actor.orgId, discoveredLoadIds);
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "confirm_compensation",
    payload: { manualDriverPayCents: input.manualDriverPayCents ?? null },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };
  await takeTripCompensationPolicyLock(tx, actor.orgId, discovered.driverId);

  let context: CompensationContext;
  try {
    context = await buildCompensationContext(
      tx,
      actor.orgId,
      tripId,
      input.manualDriverPayCents,
      discovered.driverId,
      discoveredLoadIds
    );
  } catch (error) {
    if (error instanceof TripCompensationReadError) {
      if (error.details?.currentDriverId) {
        return writeFailure("trip_driver_changed", error.message, error.details);
      }
      return failureFromReadError(error);
    }
    throw error;
  }
  if (context.trip.settledOnSettlementId) {
    return writeFailure(
      "trip_compensation_settled",
      "This Trip is already part of a driver settlement and its pay cannot be reissued."
    );
  }
  const blocking = context.preview.activeCompensation;
  if (blocking) {
    // Name the state that actually blocks. The partial unique
    // "TripCompensation_active_trip_key" allows one non-Voided row per Trip, and
    // void now clears EITHER state — so this refusal points at a path that works.
    return writeFailure(
      "trip_compensation_exists",
      blocking.status === "Draft"
        ? "A draft driver-pay record already exists for this Trip. Void it before confirming new pay."
        : "Confirmed driver pay already exists for this Trip.",
      { compensationId: blocking.id, status: blocking.status }
    );
  }
  const loadIds = context.preview.loads.map(({ loadId }) => loadId);
  const claimedLoads = await tx.tripCompensationLoad.findMany({
    where: { orgId: actor.orgId, loadId: { in: loadIds }, voidedAt: null },
    select: { loadId: true, tripCompensationId: true },
  });
  if (claimedLoads.length > 0) {
    return writeFailure(
      "trip_compensation_load_in_use",
      "A load is already funding another active Trip compensation.",
      { loadIds: claimedLoads.map(({ loadId }) => loadId) }
    );
  }

  const now = new Date();
  const calculation = context.preview.calculation;
  const created = await tx.tripCompensation.create({
    data: {
      orgId: actor.orgId,
      tripId,
      policyId: calculation.policyId,
      status: "Confirmed",
      grossBasisCents: calculation.grossBasisCents,
      vehicleCount: context.preview.context.vehicleCount,
      mileageBasisMiles: context.preview.context.mileageBasisMiles,
      stopCount: context.preview.context.stopCount,
      driverPayCents: calculation.driverPayCents,
      contributionCents: calculation.contributionCents,
      calculationSnapshot: confirmationSnapshot(context.preview, now),
      confirmedAt: now,
    },
    select: { id: true },
  });
  await tx.tripCompensationLoad.createMany({
    data: context.preview.loads.map((load) => ({
      orgId: actor.orgId,
      tripCompensationId: created.id,
      loadId: load.loadId,
      allocatedGrossCentsAtConfirm: load.allocatedGrossCents,
    })),
  });
  const commandReceipt = receipt(context.trip, "compensation_confirmed", created.id);
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "confirm_compensation",
    actorUserId: actor.userId,
    expectedVersion: null,
    payloadHash: command.payloadHash,
    receipt: commandReceipt,
    resultDetails: {
      policyId: calculation.policyId,
      grossBasisCents: calculation.grossBasisCents,
      driverPayCents: calculation.driverPayCents,
      contributionCents: calculation.contributionCents,
    },
  });
  await logActionCritical(actor, {
    action: "trip.compensation.confirm",
    entityType: "TripCompensation",
    entityId: created.id,
    changes: {
      before: null,
      after: {
        tripId,
        driverId: context.preview.driverId,
        policyId: calculation.policyId,
        grossBasisCents: calculation.grossBasisCents,
        driverPayCents: calculation.driverPayCents,
        contributionCents: calculation.contributionCents,
        loadIds,
      },
    },
    route: `POST /api/trips/${tripId}/compensation`,
  }, tx);
  return { ok: true, receipt: commandReceipt };
}

export async function voidTripCompensationTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripCompensationVoidInput
): Promise<TripWriteResult> {
  const discovered = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: { driverId: true },
  });
  if (!discovered) return writeFailure("trip_not_found", "Trip not found.");
  if (!discovered.driverId) {
    return writeFailure("trip_driver_missing", "This Trip has no assigned driver.");
  }
  const lockedDrivers = await lockLoadDriverRowsTx(tx, actor.orgId, [discovered.driverId]);
  if (lockedDrivers.length !== 1) {
    return writeFailure("driver_not_found", "The assigned driver no longer exists.");
  }
  const command = await beginTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "void_compensation",
    payload: { reason: input.reason },
  });
  if (command.kind === "collision") return idempotencyCollision();
  if (command.kind === "replay") return { ok: true, receipt: command.receipt };

  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: tripSourceSelect,
  });
  if (!trip) return writeFailure("trip_not_found", "Trip not found.");
  if (trip.driverId !== discovered.driverId) {
    return writeFailure(
      "trip_driver_changed",
      "The Trip driver changed while compensation was being voided. Refresh and try again."
    );
  }
  if (trip.settledOnSettlementId) {
    return writeFailure(
      "trip_compensation_settled",
      "Void the driver settlement before voiding this Trip's compensation."
    );
  }
  // Whatever occupies the Trip's one active pay slot is what void clears — a
  // Draft included. Loading only "Confirmed" here is what let a Draft row (the
  // schema default) wedge the Trip forever: confirm refused because a row
  // existed, void refused because it was not Confirmed.
  const active = await tx.tripCompensation.findFirst({
    // prisma-not-ok: TripCompensation.status is NOT NULL; only Voided is excluded.
    where: { orgId: actor.orgId, tripId, status: { not: "Voided" } },
    include: { loads: { where: { voidedAt: null }, select: { id: true } } },
  });
  if (!active) {
    return writeFailure(
      "trip_compensation_not_found",
      "No active driver pay exists for this Trip."
    );
  }
  const now = new Date();
  const released = await tx.tripCompensationLoad.updateMany({
    where: { orgId: actor.orgId, tripCompensationId: active.id, voidedAt: null },
    data: { voidedAt: now },
  });
  if (released.count !== active.loads.length) {
    return writeFailure(
      "trip_compensation_invalid",
      "The compensation load set changed concurrently. Refresh and try again."
    );
  }
  // CAS on the exact status read under the locks. `confirmedAt` is left alone:
  // a discarded Draft was never confirmed and must not claim it was
  // (TripCompensation_status_shape_check permits Voided without it).
  const voided = await tx.tripCompensation.updateMany({
    where: { id: active.id, orgId: actor.orgId, status: active.status, voidedAt: null },
    data: { status: "Voided", voidedAt: now },
  });
  if (voided.count !== 1) {
    return writeFailure(
      "trip_compensation_invalid",
      "The compensation changed concurrently. Refresh and try again."
    );
  }
  const commandReceipt = receipt(trip, "compensation_voided", active.id);
  await storeTripCommand(tx, {
    orgId: actor.orgId,
    tripId,
    requestId: input.requestId,
    command: "void_compensation",
    actorUserId: actor.userId,
    expectedVersion: null,
    payloadHash: command.payloadHash,
    receipt: commandReceipt,
    resultDetails: { reason: input.reason, voidedStatus: active.status },
  });
  await logActionCritical(actor, {
    action: "trip.compensation.void",
    entityType: "TripCompensation",
    entityId: active.id,
    changes: {
      before: {
        status: active.status,
        driverPayCents: active.driverPayCents,
        contributionCents: active.contributionCents,
      },
      after: { status: "Voided", voidedAt: now.toISOString(), reason: input.reason },
    },
    route: `DELETE /api/trips/${tripId}/compensation`,
  }, tx);
  return { ok: true, receipt: commandReceipt };
}
