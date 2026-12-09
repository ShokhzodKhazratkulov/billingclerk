import "server-only";

import type { Prisma } from "@prisma/client";
import { lockFleetAssetsForAssignment } from "@/lib/loads/equipment-assignment";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import type { TripWriteFailure } from "./command-store";
import { readTripResourceConflicts, type TripResourceWindow } from "./resource-availability";

export interface TripResourceSelection {
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
}

/** Lock and re-read resource liveness before a Trip stores these foreign keys. */
export async function validateTripResources(
  tx: Prisma.TransactionClient,
  orgId: string,
  selection: TripResourceSelection,
  options?: {
    window: TripResourceWindow;
    excludeTripId?: string | null;
    /** Caller already holds Driver then fleet locks in the shared global order. */
    locksAlreadyHeld?: boolean;
  }
): Promise<TripWriteFailure | null> {
  // Match the established driver-profile mutation order: Driver first, then
  // fleet assets. Reversing these two creates Driver→Asset / Asset→Driver
  // deadlocks against PUT /api/drivers.
  if (!options?.locksAlreadyHeld) {
    if (selection.driverId) {
      await lockLoadDriverRowsTx(tx, orgId, [selection.driverId]);
    }
    await lockFleetAssetsForAssignment(tx, orgId, selection);
  }
  if (selection.driverId) {
    const driver = await tx.driver.findFirst({
      where: { id: selection.driverId, orgId, status: "Active" },
      select: { id: true },
    });
    if (!driver) {
      return { ok: false, code: "driver_not_found", message: "That driver is not active." };
    }
  }
  if (selection.truckId) {
    const truck = await tx.truck.findFirst({
      where: { id: selection.truckId, orgId, archivedAt: null },
      select: { status: true },
    });
    if (!truck) {
      return { ok: false, code: "truck_not_found", message: "That truck no longer exists or has been retired." };
    }
    if (truck.status !== "Active") {
      return { ok: false, code: "truck_out_of_service", message: "That truck is out of service." };
    }
  }
  if (selection.trailerId) {
    const trailer = await tx.trailer.findFirst({
      where: { id: selection.trailerId, orgId, archivedAt: null },
      select: { status: true },
    });
    if (!trailer) {
      return { ok: false, code: "trailer_not_found", message: "That trailer no longer exists or has been retired." };
    }
    if (trailer.status !== "Active") {
      return { ok: false, code: "trailer_out_of_service", message: "That trailer is out of service." };
    }
  }
  if (options) {
    const conflict = (await readTripResourceConflicts(
      tx,
      orgId,
      selection,
      options.window,
      options.excludeTripId ?? null
    ))[0];
    if (conflict) {
      const code = conflict.resource === "driver"
        ? "driver_unavailable"
        : conflict.resource === "truck"
          ? "truck_unavailable"
          : "trailer_unavailable";
      return { ok: false, code, message: conflict.message };
    }
  }
  return null;
}
