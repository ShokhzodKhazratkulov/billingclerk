import "server-only";
import { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";

/**
 * Shared Truck/Trailer assignment locks and liveness checks. Equipment is now
 * selected on Driver profiles; PTI uses the same lock namespace so a profile
 * assignment cannot race an OutOfService safety transition.
 *
 * Composite FKs own tenant safety. The checks below add liveness semantics the
 * FK cannot express: archived/out-of-service assets cannot become a driver's
 * current rig.
 */

/** Which side of the patch failed its lookup; null when both are fine. */
export type FleetAssetAssignmentIssue =
  | "truck_missing"
  | "truck_out_of_service"
  | "trailer_missing"
  | "trailer_out_of_service"
  | null;

export interface FleetAssetSelection {
  truckId?: string | null;
  trailerId?: string | null;
}

export interface ResolvedFleetAssetSelection {
  truck?: { id: string; unitNumber: string } | null;
  trailer?: {
    id: string;
    unitNumber: string;
    trailerType: string;
    nominalVehicleCapacity: number;
    enclosed: boolean;
  } | null;
}

/**
 * One lock namespace shared by PTI grounding and every load equipment writer.
 * Keys are sorted before acquisition so two transactions selecting the same
 * truck/trailer pair can never take those locks in opposite order.
 */
export function fleetAssetAdvisoryLockKeys(
  orgId: string,
  selection: FleetAssetSelection
): string[] {
  const keys = [
    selection.truckId
      ? `${orgId}:fleet-asset:truck:${selection.truckId}`
      : null,
    selection.trailerId
      ? `${orgId}:fleet-asset:trailer:${selection.trailerId}`
      : null,
  ].filter((key): key is string => key !== null);
  return [...new Set(keys)].sort();
}

export function fleetAssetAdvisoryLockKeysForSelections(
  orgId: string,
  selections: readonly FleetAssetSelection[]
): string[] {
  return [...new Set(selections.flatMap((selection) =>
    fleetAssetAdvisoryLockKeys(orgId, selection)
  ))].sort();
}

/**
 * Hold all selected asset locks until the surrounding transaction completes.
 * The caller MUST perform its liveness/status read after this resolves; a read
 * before the lock is only a hint and cannot authorize an assignment.
 */
export async function lockFleetAssetsForAssignment(
  tx: Prisma.TransactionClient,
  orgId: string,
  selection: FleetAssetSelection
): Promise<void> {
  await lockFleetAssetSelectionsForAssignment(tx, orgId, [selection]);
}

/** Lock old + new rigs together in one stable order during reassignment. */
export async function lockFleetAssetSelectionsForAssignment(
  tx: Prisma.TransactionClient,
  orgId: string,
  selections: readonly FleetAssetSelection[]
): Promise<void> {
  for (const key of fleetAssetAdvisoryLockKeysForSelections(orgId, selections)) {
    await takeAdvisoryXactLock(tx, key);
  }
}

/**
 * Lock the driver row before changing its rig. PTI locks the asset first then
 * performs a plain MVCC read of Driver. This ordering means PTI either finishes
 * against the old committed rig before reassignment, or waits and sees the new
 * committed rig; it can never authorize the old rig mid-change.
 */
export async function lockDriverEquipmentRow(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverId: string
): Promise<{ id: string; truckId: string | null; trailerId: string | null } | null> {
  const rows = await lockLoadDriverRowsTx(tx, orgId, [driverId]);
  return rows[0] ?? null;
}

/**
 * Resolve only keys present in a partial driver patch. `undefined` means leave
 * the existing link untouched; null/empty means clear it. Callers lock first.
 */
export async function resolveFleetAssetSelection(
  tx: Prisma.TransactionClient,
  orgId: string,
  selection: FleetAssetSelection
): Promise<
  | { issue: Exclude<FleetAssetAssignmentIssue, null> }
  | { issue: null; assets: ResolvedFleetAssetSelection }
> {
  const assets: ResolvedFleetAssetSelection = {};
  if (selection.truckId !== undefined) {
    if (!selection.truckId) {
      assets.truck = null;
    } else {
      const truck = await tx.truck.findFirst({
        where: { id: selection.truckId, orgId, archivedAt: null },
        select: { id: true, unitNumber: true, status: true },
      });
      if (!truck) return { issue: "truck_missing" };
      if (truck.status === "OutOfService") return { issue: "truck_out_of_service" };
      assets.truck = { id: truck.id, unitNumber: truck.unitNumber };
    }
  }
  if (selection.trailerId !== undefined) {
    if (!selection.trailerId) {
      assets.trailer = null;
    } else {
      const trailer = await tx.trailer.findFirst({
        where: { id: selection.trailerId, orgId, archivedAt: null },
        select: {
          id: true,
          unitNumber: true,
          status: true,
          trailerType: true,
          nominalVehicleCapacity: true,
          enclosed: true,
        },
      });
      if (!trailer) return { issue: "trailer_missing" };
      if (trailer.status === "OutOfService") return { issue: "trailer_out_of_service" };
      assets.trailer = {
        id: trailer.id,
        unitNumber: trailer.unitNumber,
        trailerType: trailer.trailerType,
        nominalVehicleCapacity: trailer.nominalVehicleCapacity,
        enclosed: trailer.enclosed,
      };
    }
  }
  return { issue: null, assets };
}
