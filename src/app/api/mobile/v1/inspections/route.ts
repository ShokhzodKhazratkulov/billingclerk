import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import {
  getOrCreateActiveInspection,
  rotateInspectionToken,
  VehicleSelectionRequiredError,
} from "@/lib/inspection";
import {
  directInspectionExecutionScope,
  tripInspectionExecutionScope,
} from "@/lib/inspection-execution-scope";
import { requireMobileContext } from "@/lib/mobile/context";
import { mobileInspectionCreateSchema } from "@/lib/mobile/inspection-scope-contract";
import { NATIVE_TRIP_WORKSPACE_STATUSES } from "@/lib/mobile/active-work";
import { captureError } from "@/lib/observe";
import {
  lockLoadDriverRowsTx,
  lockOrdersThenLoadsTx,
} from "@/lib/p6/load-update-guard";
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  requireTripWritesEnabledTx,
  TripOperationsDisabledError,
} from "@/lib/trips/settings";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CAPTURE_ROLES = new Set(["owner", "admin", "dispatcher", "driver"]);

export async function POST(request: NextRequest) {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!CAPTURE_ROLES.has(ctx.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const parsed = parseOr400(
      mobileInspectionCreateSchema,
      await request.json().catch(() => null)
    );
    if (parsed instanceof NextResponse) return parsed;
    if (parsed.tripScope && (ctx.role !== "driver" || !ctx.driverId)) {
      return NextResponse.json(
        { error: "Trip inspection capture is available only to the assigned driver." },
        { status: 403 }
      );
    }

    const runMint = () =>
      withOrg(ctx.orgId, async (tx) => {
        let lockedTripOrderId: string | null | undefined;
        if (parsed.tripScope) {
          // The feature lock makes disable a hard write barrier. The Trip lock
          // serializes the final authorization read with Trip execution and
          // plan changes. It MUST come after Driver -> Order -> Load: Trip
          // execution takes that canonical prefix before its Trip lock, while
          // inspection creation also re-enters the Order lock. Reversing the
          // two would deadlock those transactions rather than authorize them.
          await requireTripWritesEnabledTx(tx, ctx.orgId);
          const discoveredLoad = await tx.load.findFirst({
            where: {
              id: parsed.loadId,
              orgId: ctx.orgId,
              driverId: ctx.driverId!,
            },
            select: { id: true, orderId: true },
          });
          if (!discoveredLoad) return null;
          await lockLoadDriverRowsTx(tx, ctx.orgId, [ctx.driverId]);
          await lockOrdersThenLoadsTx(tx, ctx.orgId, [
            { loadId: discoveredLoad.id, orderId: discoveredLoad.orderId },
          ]);
          lockedTripOrderId = discoveredLoad.orderId;
          await takeAdvisoryXactLock(
            tx,
            `${ctx.orgId}:trip:${parsed.tripScope.tripId}`
          );
        }
        const load = await tx.load.findFirst({
          where: {
            id: parsed.loadId,
            orgId: ctx.orgId,
            ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
          },
          select: {
            id: true,
            orderId: true,
            driverId: true,
            status: true,
            driverWorkflow: { select: { state: true, vehicleId: true } },
            assignedVehicles: {
              where: { voidedAt: null },
              select: { id: true },
            },
            tripLoads: {
              where: {
                removedAt: null,
              // WORKSPACE, intentionally — not the ownership set. This clause
              // only resolves WHICH trip the driver is executing on right now,
              // to scope the read; authorization is decided elsewhere. A
              // Completed trip is no longer a workspace, so it must not answer
              // that question (D-2026-0908-33 review).
                trip: { status: { in: [...NATIVE_TRIP_WORKSPACE_STATUSES] } },
              },
              select: { tripId: true },
              take: 1,
            },
          },
        });
        if (!load) return null;
        if (!load.driverId) return { driverRequired: true as const };
        if (parsed.tripScope) {
          // The schema makes this impossible, but keep the database predicate
          // fail-closed if the contract is ever loosened independently.
          const tripVehicleId = parsed.vehicleId;
          if (!tripVehicleId) {
            return {
              tripScopeConflict: true as const,
              reason: "trip_scope_invalid" as const,
            };
          }
          // `getOrCreateActiveInspection` re-enters the owning Order lock. If
          // discovery raced an Order reassignment before the Load lock landed,
          // taking that new Order after the Trip lock would invert the global
          // order. Refuse this stale snapshot; a retry discovers and locks the
          // new canonical prefix.
          if (load.orderId !== lockedTripOrderId) {
            return {
              tripScopeConflict: true as const,
              reason: "trip_scope_invalid" as const,
            };
          }
          const movement = await tx.vehicleMovement.findFirst({
            where: {
              id: parsed.tripScope.movementId,
              orgId: ctx.orgId,
              tripId: parsed.tripScope.tripId,
              loadId: parsed.loadId,
              vehicleId: tripVehicleId,
              removedAt: null,
            },
            select: {
              status: true,
              pickupStopId: true,
              deliveryStopId: true,
              trip: { select: { driverId: true, status: true } },
              tripLoad: { select: { tripId: true, removedAt: true } },
              pickupStop: { select: { status: true } },
              deliveryStop: { select: { status: true } },
            },
          });
          if (
            !movement ||
            movement.tripLoad.removedAt ||
            movement.tripLoad.tripId !== parsed.tripScope.tripId ||
            movement.trip.driverId !== ctx.driverId ||
            movement.trip.status !== "InProgress" ||
            !load.assignedVehicles.some(({ id }) => id === tripVehicleId)
          ) {
            return {
              tripScopeConflict: true as const,
              reason: "trip_scope_invalid" as const,
            };
          }
          const pickup = parsed.phase === "Pickup";
          const phaseStopId = pickup
            ? movement.pickupStopId
            : movement.deliveryStopId;
          if (phaseStopId !== parsed.tripScope.stopId) {
            return {
              tripScopeConflict: true as const,
              reason: "trip_scope_invalid" as const,
            };
          }
          const phaseStop = pickup
            ? movement.pickupStop
            : movement.deliveryStop;
          if (!["Arrived", "Working"].includes(phaseStop.status)) {
            return {
              tripScopeConflict: true as const,
              reason: "trip_stop_not_arrived" as const,
            };
          }
          const expectedMovementStatus = pickup ? "Planned" : "PickedUp";
          const loadStateMatches = pickup
            ? ["Pending", "InTransit"].includes(load.status)
            : load.status === "InTransit";
          if (
            movement.status !== expectedMovementStatus ||
            !loadStateMatches
          ) {
            return {
              tripScopeConflict: true as const,
              reason: "trip_movement_state_conflict" as const,
            };
          }
        } else if (ctx.role === "driver") {
          if (load.tripLoads.length > 0) {
            return { tripScopeRequired: true as const };
          }
          const requiredState =
            parsed.phase === "Pickup" ? "VinVerified" : "DeliveryArrived";
          if (load.driverWorkflow?.state !== requiredState) {
            return {
              workflowConflict: true as const,
              requiredState,
            };
          }
          // The workflow pins ONE vehicleId at validate-vin, but the completion
          // gate walks every assigned vehicle. Refusing every other vehicle
          // here left the driver of a multi-car load with a correct refusal and
          // no way to satisfy it. Any vehicle actually on the manifest may be
          // inspected; the gate remains the authority on whether the load may
          // advance.
          const onManifest = load.assignedVehicles.some(
            (vehicle) => vehicle.id === parsed.vehicleId
          );
          const pinned =
            !load.driverWorkflow.vehicleId ||
            parsed.vehicleId === load.driverWorkflow.vehicleId;
          if (!onManifest && !pinned) {
            return {
              workflowConflict: true as const,
              requiredState,
            };
          }
        }

        const inspection = await getOrCreateActiveInspection(
          ctx.orgId,
          parsed.loadId,
          tx,
          parsed.vehicleId
        );
        if (!inspection.vehicleId) throw new VehicleSelectionRequiredError();
        const executionScope = parsed.tripScope
          ? tripInspectionExecutionScope({
              driverId: load.driverId,
              loadId: parsed.loadId,
              vehicleId: inspection.vehicleId,
              ...parsed.tripScope,
            })
          : directInspectionExecutionScope({
              driverId: load.driverId,
              loadId: parsed.loadId,
              vehicleId: inspection.vehicleId,
            });
        const token = await rotateInspectionToken(
          ctx.orgId,
          inspection.id,
          parsed.phase,
          executionScope,
          tx
        );
        await logAction(
          ctx,
          {
            action: "loadInspection.link",
            entityType: "LoadInspection",
            entityId: inspection.id,
            changes: {
              loadId: parsed.loadId,
              phase: parsed.phase,
              via: "native-ios",
              ...(parsed.tripScope
                ? {
                    tripId: parsed.tripScope.tripId,
                    stopId: parsed.tripScope.stopId,
                    movementId: parsed.tripScope.movementId,
                  }
                : {}),
            },
            route: "POST /api/mobile/v1/inspections",
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
        return { inspectionId: inspection.id, token: token.token };
      });

    let result: Awaited<ReturnType<typeof runMint>>;
    try {
      result = await runMint();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      result = await runMint();
    }

    if (!result) return NextResponse.json({ error: "Load not found" }, { status: 404 });
    if ("driverRequired" in result) {
      return NextResponse.json(
        {
          error: "Assign a driver to this load before starting an inspection.",
          reason: "driver_required",
        },
        { status: 409 }
      );
    }
    if ("workflowConflict" in result) {
      return NextResponse.json(
        {
          error: `Complete the ${result.requiredState} workflow step before opening this inspection.`,
          reason: "workflow_conflict",
        },
        { status: 409 }
      );
    }
    if ("tripScopeRequired" in result) {
      return NextResponse.json(
        {
          error: "Open this inspection from the vehicle's current Trip stop.",
          reason: "trip_scope_required",
        },
        { status: 409 }
      );
    }
    if ("tripScopeConflict" in result) {
      return NextResponse.json(
        {
          error: "This Trip inspection is no longer authorized by the current plan.",
          reason: result.reason,
        },
        { status: 409 }
      );
    }
    return NextResponse.json({ ...result, phase: parsed.phase });
  } catch (error) {
    if (error instanceof TripOperationsDisabledError) {
      return NextResponse.json(
        { error: error.message, reason: "trip_operations_disabled" },
        { status: 403 }
      );
    }
    if (error instanceof VehicleSelectionRequiredError) {
      return NextResponse.json(
        { error: error.message, reason: "vehicle_selection_required" },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.mobile.inspections.POST", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to start inspection" }, { status: 500 });
  }
}
