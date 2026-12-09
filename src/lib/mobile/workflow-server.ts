import "server-only";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import { bindPtiBeforeLoadingRig, capturePtiOperationPhase } from "@/lib/pti-operation-context";
import { getPtiTransitionGate, type PtiWorkGate } from "@/lib/pti-policy";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { z } from "zod";
import { logAction } from "@/lib/audit";
import type { PhotoAngle } from "@/lib/inspection-shared";
import { applyDeliveredPatch, DELIVERED_DELAY_CLEAR } from "@/lib/load-status";
import { ACTIVE_WORK_TRIP_STATUSES } from "@/lib/mobile/active-work";
import type { MobileContext } from "@/lib/mobile/context";
import {
  activeInspection,
  assignedVehiclesInspectionGate,
  seedPickupSignedAt,
  waivedVehicles,
} from "@/lib/mobile/inspection-gate";
import { parseExternalInspectionPolicy } from "@/lib/external-inspection/contract";
import { resolveCustomerInspectionPolicy } from "@/lib/external-inspection/policy";
import { codGate } from "@/lib/mobile/load-custody-gate";
import {
  DRIVER_WORKFLOW_COMMANDS,
  DRIVER_WORKFLOW_STATES,
  initialWorkflowState,
  transitionWorkflow,
  workflowView,
  type DriverWorkflowCommand,
  type DriverWorkflowState,
  type DriverWorkflowView,
} from "@/lib/mobile/workflow-contract";
import { normalizeVin } from "@/lib/p6/vehicle-contract";

export const mobileWorkflowCommandSchema = z
  .object({
    command: z.enum(DRIVER_WORKFLOW_COMMANDS),
    workflowCapability: z.literal("driver-workflow-v2").optional(),
    requestId: z
      .string()
      .min(8)
      .max(120)
      .regex(/^[A-Za-z0-9._:-]+$/, "requestId contains unsupported characters"),
    vin: z.string().trim().max(40).optional(),
    vehicleId: z.string().trim().min(1).max(100).optional(),
    location: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        accuracy: z.number().min(0).max(10_000).optional().nullable(),
      })
      .strict()
      .optional(),
    device: z
      .object({
        id: z.string().trim().min(1).max(160),
        platform: z.enum(["ios", "android"]),
        appVersion: z.string().trim().min(1).max(40),
      })
      .strict(),
  })
  .strict();

export type MobileWorkflowCommandInput = z.infer<typeof mobileWorkflowCommandSchema>;

export type WorkflowFailure =
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "update_required" }
  | { ok: false; reason: "pti_required"; pti: PtiWorkGate }
  | {
      ok: false;
      reason: "trip_owned";
      tripId: string;
      tripNumber: string;
    }
  | { ok: false; reason: "idempotency_collision" }
  | { ok: false; reason: "assignment_changed" }
  | {
      ok: false;
      reason: "invalid_state";
      actual: DriverWorkflowState;
      expected: DriverWorkflowState;
    }
  | { ok: false; reason: "vehicle_selection_required" }
  | { ok: false; reason: "vin_missing" }
  | { ok: false; reason: "vin_mismatch" }
  | { ok: false; reason: "inspection_missing" }
  | { ok: false; reason: "inspection_unsigned"; phase: "Pickup" | "Delivery" }
  | {
      ok: false;
      reason: "insufficient_evidence";
      phase: "Pickup" | "Delivery";
      missingAngles: PhotoAngle[];
    }
  | { ok: false; reason: "all_vehicles_waived" }
  | { ok: false; reason: "cod_unresolved" }
  | { ok: false; reason: "cod_scope_mismatch" }
  | { ok: false; reason: "load_status_conflict" };

export type WorkflowCommandResult =
  | {
      ok: true;
      replayed: boolean;
      workflow: DriverWorkflowView;
      earningsCents: number | null;
      inspectionId: string | null;
    }
  | WorkflowFailure;

type Db = Prisma.TransactionClient;

const workflowSelect = {
  id: true,
  driverId: true,
  vehicleId: true,
  state: true,
  ptiOperationContext: true,
} as const;

function asWorkflowState(value: string): DriverWorkflowState | null {
  return DRIVER_WORKFLOW_STATES.includes(value as DriverWorkflowState)
    ? (value as DriverWorkflowState)
    : null;
}

function stageTimestamp(command: DriverWorkflowCommand, now: Date) {
  switch (command) {
    case "acknowledge":
      return { acknowledgedAt: now };
    case "arrive-pickup":
      return { pickupArrivedAt: now };
    case "validate-vin":
      return { vinVerifiedAt: now };
    case "confirm-pickup-inspection":
      return { pickupInspectedAt: now };
    case "start-transit":
      return { inTransitAt: now };
    case "arrive-delivery":
      return { deliveryArrivedAt: now };
    case "confirm-delivery-inspection":
      return { deliveryInspectedAt: now };
    case "complete":
      return { completedAt: now };
  }
}

export async function executeMobileWorkflowCommand(
  actor: MobileContext,
  loadId: string,
  input: MobileWorkflowCommandInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<WorkflowCommandResult> {
  if (!actor.driverId) return { ok: false, reason: "not_found" };

  await lockLoadDriverRowsTx(tx, actor.orgId, [actor.driverId]);

  // Serialize every replay of one idempotency key even if a malformed client
  // tries to reuse it against a different load. Then serialize all commands for
  // the target load so state reads and evidence gates cannot race each other.
  const lockKey = `${actor.orgId}:${input.requestId}`;
  await takeAdvisoryXactLock(tx, lockKey);
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Load"
    WHERE id = ${loadId}
      AND "orgId" = ${actor.orgId}
      AND "driverId" = ${actor.driverId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "not_found" };

  const replay = await tx.loadWorkflowCommand.findFirst({
    where: { orgId: actor.orgId, requestId: input.requestId },
    select: {
      loadId: true,
      load: { select: { cargoInspectionPolicy: true } },
      command: true,
      stateAfter: true,
      earningsCents: true,
      inspectionId: true,
      workflow: { select: { vehicleId: true } },
    },
  });
  if (replay) {
    if (replay.loadId !== loadId || replay.command !== input.command) {
      return { ok: false, reason: "idempotency_collision" };
    }
    const replayState = asWorkflowState(replay.stateAfter);
    if (!replayState) return { ok: false, reason: "load_status_conflict" };
    return {
      ok: true,
      replayed: true,
      workflow: workflowView(replayState, replay.workflow.vehicleId, parseExternalInspectionPolicy(replay.load?.cargoInspectionPolicy) ? "external" : "native"),
      earningsCents: replay.earningsCents,
      inspectionId: replay.inspectionId,
    };
  }

  // A released Trip is the execution owner. This check is deliberately after
  // the Load FOR UPDATE lock and before LoadWorkflow creation, so a direct
  // command cannot race release and leave two durable execution ledgers.
  const tripOwner = await tx.tripLoad.findFirst({
    where: {
      orgId: actor.orgId,
      loadId,
      removedAt: null,
      trip: { status: { in: [...ACTIVE_WORK_TRIP_STATUSES] } },
    },
    orderBy: { addedAt: "desc" },
    select: { trip: { select: { id: true, tripNumber: true } } },
  });
  if (tripOwner) {
    return {
      ok: false,
      reason: "trip_owned",
      tripId: tripOwner.trip.id,
      tripNumber: tripOwner.trip.tripNumber,
    };
  }

  const load = await tx.load.findFirst({
    where: { id: loadId, orgId: actor.orgId, driverId: actor.driverId },
    select: {
      id: true,
      status: true,
      driverId: true,
      paymentTerms: true,
      paymentMethod: true,
      cargoInspectionPolicy: true,
      customer: { select: { cargoInspectionProviderId: true } },
      order: { select: { externalOrderId: true } },
      deliveryDate: true,
      vin: true,
      // Presence is the whole question: one row per load (@@unique on
      // orgId+loadId), and its existence IS the driver's COD resolution.
      codCollection: { select: { id: true, driverId: true, collectionStage: true, tripId: true, stopId: true, movementId: true } },
      financials: { select: { dueDate: true, driverPay: true } },
      driverWorkflow: { select: workflowSelect },
      assignedVehicles: {
        where: { voidedAt: null },
        orderBy: { position: "asc" },
        select: {
          id: true,
          rawVin: true,
          normalizedVin: true,
          vehicleInfo: true,
        },
      },
      inspections: {
        // prisma-not-ok: status is NOT NULL; the filter drops no NULLs.
        where: { status: { not: "Voided" } },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          vehicleId: true,
          pickupSignedAt: true,
          deliverySignedAt: true,
          photos: { select: { phase: true, angle: true } },
        },
      },
      // Office authorizations to finish this load without a vehicle that is not
      // physically there.
      operationsExceptions: {
        // An exception with no vehicle, or one nobody waived, releases nothing.
        // prisma-not-ok: both columns ARE nullable; dropping their NULLs is the query.
        where: { vehicleId: { not: null }, waivedAt: { not: null } },
        select: { vehicleId: true, vehicleVin: true, vehicleLabel: true },
      },
    },
  });
  if (!load || !load.driverId) return { ok: false, reason: "not_found" };

  const externalPolicy = resolveCustomerInspectionPolicy({
    storedPolicy: load.cargoInspectionPolicy,
    customerProviderId: load.customer?.cargoInspectionProviderId ?? null,
    externalReference: load.order?.externalOrderId ?? null,
    capableClient: input.workflowCapability === "driver-workflow-v2",
    unstarted: load.status === "Pending" && !load.driverWorkflow && load.inspections.length === 0,
    now,
  });
  if ((externalPolicy || load.paymentMethod === "COP") && input.workflowCapability !== "driver-workflow-v2") {
    return { ok: false, reason: "update_required" };
  }
  const mode = externalPolicy ? "external" : "native";
  if (externalPolicy && load.cargoInspectionPolicy == null) {
    await tx.load.update({ where: { id: loadId }, data: { cargoInspectionPolicy: externalPolicy } });
  }

  const waivedVehicleIds = waivedVehicles(
    load.assignedVehicles,
    load.operationsExceptions
  );

  const inferredState = initialWorkflowState({
    loadStatus: load.status,
    pickupSignedAt: seedPickupSignedAt(
      load.assignedVehicles,
      load.inspections,
      waivedVehicleIds
    ),
  });
  const workflow =
    load.driverWorkflow ??
    (await tx.loadWorkflow.create({
      data: {
        orgId: actor.orgId,
        loadId,
        driverId: actor.driverId,
        state: inferredState,
      },
      select: workflowSelect,
    }));
  if (workflow.driverId !== actor.driverId) {
    return { ok: false, reason: "assignment_changed" };
  }

  const state = asWorkflowState(workflow.state);
  if (!state) return { ok: false, reason: "load_status_conflict" };
  const transition = transitionWorkflow(state, input.command, mode);
  if (!transition.ok) {
    return {
      ok: false,
      reason: "invalid_state",
      actual: state,
      expected: transition.expected,
    };
  }

  let vehicleId = workflow.vehicleId;
  const inspection = activeInspection(load.inspections, vehicleId);
  if (input.command === "validate-vin") {
    const selectedVehicle =
      input.vehicleId
        ? load.assignedVehicles.find((vehicle) => vehicle.id === input.vehicleId)
        : load.assignedVehicles.length === 1
          ? load.assignedVehicles[0]
          : null;
    if (load.assignedVehicles.length > 1 && !selectedVehicle) {
      return { ok: false, reason: "vehicle_selection_required" };
    }
    const expectedVin = selectedVehicle
      ? selectedVehicle.normalizedVin ?? normalizeVin(selectedVehicle.rawVin)
      : normalizeVin(load.vin);
    const observedVin = normalizeVin(input.vin);
    if (!expectedVin || !observedVin) return { ok: false, reason: "vin_missing" };
    if (expectedVin !== observedVin) return { ok: false, reason: "vin_mismatch" };
    vehicleId = selectedVehicle?.id ?? null;
  }

  if (input.command === "confirm-pickup-inspection") {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      load.assignedVehicles,
      load.inspections,
      vehicleId,
      waivedVehicleIds
    );
    if (gate) return gate;
  }
  if (input.command === "confirm-delivery-inspection") {
    const gate = assignedVehiclesInspectionGate(
      "Delivery",
      load.assignedVehicles,
      load.inspections,
      vehicleId,
      waivedVehicleIds
    );
    if (gate) return gate;
  }

  if (input.command === "start-transit") {
    await bindPtiBeforeLoadingRig(actor, { kind: "load", id: loadId }, tx);
    const pti = await getPtiTransitionGate(actor, { phase: "beforeLoading", operation: { kind: "load", id: loadId }, now }, tx);
    if (!pti.allowed) return { ok: false, reason: "pti_required", pti };
    // Re-check custody at the moment the freight actually moves, for the same
    // reason `complete` does: the pickup gate ran at confirm-pickup-inspection,
    // and a vehicle added to the order in between would otherwise leave the
    // yard with no evidence at all. The load row is locked FOR UPDATE, so this
    // cannot race.
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      load.assignedVehicles,
      load.inspections,
      vehicleId,
      waivedVehicleIds
    );
    if (gate && (!externalPolicy || gate.reason === "all_vehicles_waived")) return gate;
    const cash = codGate(load, "Pickup");
    if (cash) return cash;
    const result = await tx.load.updateMany({
      where: {
        id: loadId,
        orgId: actor.orgId,
        driverId: actor.driverId,
        status: "Pending",
      },
      data: { status: "InTransit" },
    });
    if (result.count !== 1) return { ok: false, reason: "load_status_conflict" };
    await tx.driver.updateMany({
      where: {
        id: actor.driverId,
        orgId: actor.orgId,
        status: "Active",
      },
      data: {
        availabilityStatus: "OnLoad",
        availabilityNote: null,
        availabilityUpdatedAt: now,
      },
    });
  }

  let stoppedLocationShares = 0;
  if (input.command === "complete") {
    if (load.status !== "InTransit") {
      return { ok: false, reason: "load_status_conflict" };
    }
    // Re-check custody at the point the load actually goes Delivered. The
    // delivery gate ran back at confirm-delivery-inspection; a vehicle added to
    // the order in between would otherwise be delivered with no evidence. The
    // load row is already locked FOR UPDATE, so this cannot race.
    const gate = assignedVehiclesInspectionGate(
      "Delivery",
      load.assignedVehicles,
      load.inspections,
      vehicleId,
      waivedVehicleIds
    );
    if (gate && (!externalPolicy || gate.reason === "all_vehicles_waived")) return gate;
    // Cash owed at the door is settled before the load is called Delivered.
    // The journey spec's guardrail is "zero COD-required completions without
    // COD resolution or audited override". Which methods count and who may
    // authorise a release override remain open carrier policy (journey spec
    // section 19); this gate does not decide either — it only refuses silence.
    //
    // The rule itself lives in `load-custody-gate.ts` because the Telegram Mini
    // App's `POST /api/tma/deliver` reaches this same transition and must
    // refuse on identical terms. One implementation, two front doors.
    const cod = codGate(load);
    if (cod) return cod;
    const delivered = applyDeliveredPatch(
      load,
      load.financials,
      {
        nextStatus: "Delivered",
        explicitDeliveryDate: null,
        hasIncomingDueDate: false,
      },
      now
    );
    const result = await tx.load.updateMany({
      where: {
        id: loadId,
        orgId: actor.orgId,
        driverId: actor.driverId,
        status: "InTransit",
      },
      data: {
        status: "Delivered",
        ...DELIVERED_DELAY_CLEAR,
        ...(delivered.stampDeliveryDate ? { deliveryDate: now } : {}),
      },
    });
    if (result.count !== 1) return { ok: false, reason: "load_status_conflict" };
    const stopped = await tx.driverLocationShare.updateMany({
      where: {
        orgId: actor.orgId,
        loadId,
        driverId: actor.driverId,
        status: "Active",
      },
      data: { status: "Stopped", stoppedAt: now },
    });
    stoppedLocationShares = stopped.count;
    const remainingActiveLoads = await tx.load.count({
      where: {
        orgId: actor.orgId,
        driverId: actor.driverId,
        // prisma-not-ok: Load.status is non-nullable; excludes only terminal loads.
        status: { notIn: ["Delivered", "Cancelled"] },
      },
    });
    if (remainingActiveLoads === 0) {
      await tx.driver.updateMany({
        where: {
          id: actor.driverId,
          orgId: actor.orgId,
          status: "Active",
          availabilityStatus: "OnLoad",
        },
        data: {
          availabilityStatus: "Available",
          availabilityNote: null,
          availabilityUpdatedAt: now,
        },
      });
    }
    if (delivered.autoDueDate) {
      await tx.financials.upsert({
        where: { loadId },
        create: {
          orgId: actor.orgId,
          loadId,
          grossRate: 0,
          driverPay: 0,
          netProfit: 0,
          dueDate: delivered.autoDueDate,
        },
        update: { dueDate: delivered.autoDueDate },
      });
    }
  }

  const operationPhase = input.command === "arrive-pickup" ? "beforeLoading"
    : input.command === "complete" ? "afterUnloading" : null;
  const operationContext = operationPhase ? await capturePtiOperationPhase(actor, {
    operation: { kind: "load", id: loadId }, phase: operationPhase, eventAt: now,
    context: workflow.ptiOperationContext,
  }, tx) : undefined;

  const nextWorkflow = await tx.loadWorkflow.update({
    where: { loadId },
    data: {
      state: transition.state,
      ...(operationContext ? { ptiOperationContext: operationContext } : {}),
      ...stageTimestamp(input.command, now),
      ...(input.command === "validate-vin" ? { vehicleId } : {}),
    },
    select: workflowSelect,
  });
  const earningsCents =
    input.command === "complete" ? (load.financials?.driverPay ?? null) : null;
  const inspectionId = inspection?.id ?? null;
  await tx.loadWorkflowCommand.create({
    data: {
      orgId: actor.orgId,
      workflowId: nextWorkflow.id,
      loadId,
      driverId: actor.driverId,
      requestId: input.requestId,
      command: input.command,
      stateBefore: state,
      stateAfter: transition.state,
      actorUserId: actor.userId,
      actorRole: actor.role,
      deviceId: input.device.id,
      devicePlatform: input.device.platform,
      appVersion: input.device.appVersion,
      lat: input.location?.lat ?? null,
      lng: input.location?.lng ?? null,
      accuracy: input.location?.accuracy ?? null,
      earningsCents,
      inspectionId,
    },
  });
  await logAction(
    actor,
    {
      action: `load.workflow.${input.command}`,
      entityType: "LoadWorkflow",
      entityId: nextWorkflow.id,
      changes: {
        before: { state },
        after: {
          state: transition.state,
          loadId,
          deviceId: input.device.id,
          locationCaptured: Boolean(input.location),
          locationSharingStopped: stoppedLocationShares > 0,
        },
      },
      route: "POST /api/mobile/v1/loads/[id]/workflow",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return {
    ok: true,
    replayed: false,
    workflow: workflowView(transition.state, nextWorkflow.vehicleId, mode),
    earningsCents,
    inspectionId,
  };
}
