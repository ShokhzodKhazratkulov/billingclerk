import "server-only";
import type { MobileContext } from "@/lib/mobile/context";
import type {
  MobilePtiEquipmentOption,
  PtiEquipmentEmptyReason,
  PtiEquipmentType,
} from "@/lib/mobile/pti-contract";
import type { Db } from "@/lib/pti-db";
import { inferPtiEquipmentType } from "@/lib/pti-templates";
import { PTI_EQUIPMENT_TRIP_STATUSES } from "@/lib/mobile/active-work";
import { lockFleetAssetsForAssignment } from "@/lib/loads/equipment-assignment";

export interface AssignedPtiEquipment {
  id: string;
  truckId: string;
  truckUnitNumber: string;
  trailerId: string | null;
  trailerUnitNumber: string | null;
  tripId: string | null;
  equipmentType: PtiEquipmentType;
}

function optionLabel(option: AssignedPtiEquipment): string {
  const units = option.trailerUnitNumber
    ? `${option.truckUnitNumber} + ${option.trailerUnitNumber}`
    : option.truckUnitNumber;
  // A rig offered without a trip is the driver's own linked equipment — a
  // pre-trip inspection needs no load (owner ruling 2026-09-08), so the label
  // must not claim one.
  return option.tripId ? `${units} · assigned trip` : `${units} · your rig`;
}

/**
 * The real, active rigs this driver may pre-trip.
 *
 * A PTI is a DOT inspection of the driver's own truck and trailer, done before
 * a shift — NOT a step in a load's workflow (owner ruling, 2026-09-08). So the
 * driver's linked profile rig is always offered while that truck is Active and
 * unarchived, whether or not anything is dispatched. An active Trip, when one
 * exists, contributes its own rig and carries `tripId` onto the inspection
 * record; its absence never empties the list. Before this ruling the direct
 * branch required an active, trip-free Load, which is why a driver with work on
 * his Today screen could still be told "No active load or trip".
 *
 * Retired or OutOfService assets are excluded at the read itself, so a stale
 * client can never start a new PTI against one, and submitPti re-runs this same
 * resolver in its write tx.
 */
export async function assignedPtiEquipment(
  actor: MobileContext,
  tx: Db
): Promise<AssignedPtiEquipment[]> {
  if (!actor.driverId) return [];

  const driver = await tx.driver.findFirst({
    where: { id: actor.driverId, orgId: actor.orgId },
    select: {
      trailerType: true,
      truckId: true,
      trailerId: true,
      truck: {
        select: { unitNumber: true, status: true, archivedAt: true },
      },
      trailer: {
        select: {
          unitNumber: true,
          trailerType: true,
          status: true,
          archivedAt: true,
        },
      },
    },
  });
  const fallbackType = inferPtiEquipmentType(driver?.trailerType ?? null);

  const trips = await tx.trip.findMany({
    where: {
      orgId: actor.orgId,
      driverId: actor.driverId,
      status: { in: [...PTI_EQUIPMENT_TRIP_STATUSES] },
      // prisma-not-ok: a PTI assignment must name a real truck; NULL means unassigned.
      truckId: { not: null },
      truck: { is: { archivedAt: null, status: "Active" } },
      OR: [
        { trailerId: null },
        { trailer: { is: { archivedAt: null, status: "Active" } } },
      ],
    },
    select: {
      id: true,
      truckId: true,
      trailerId: true,
      truck: { select: { unitNumber: true } },
      trailer: { select: { unitNumber: true, trailerType: true } },
    },
    orderBy: [{ plannedStartAt: "asc" }, { createdAt: "asc" }],
    take: 20,
  });

  const unique = new Map<string, AssignedPtiEquipment>();
  for (const trip of trips) {
    if (!trip.truckId || !trip.truck) continue;
    const key = `${trip.truckId}:${trip.trailerId ?? "none"}`;
    unique.set(key, {
      id: `trip:${trip.id}`,
      truckId: trip.truckId,
      truckUnitNumber: trip.truck.unitNumber,
      trailerId: trip.trailerId,
      trailerUnitNumber: trip.trailer?.unitNumber ?? null,
      tripId: trip.id,
      equipmentType: inferPtiEquipmentType(
        trip.trailer?.trailerType ?? driver?.trailerType ?? null
      ),
    });
  }
  if (
    driver?.truckId &&
    driver.truck &&
    driver.truck.archivedAt === null &&
    driver.truck.status === "Active" &&
    (!driver.trailerId ||
      (driver.trailer &&
        driver.trailer.archivedAt === null &&
        driver.trailer.status === "Active"))
  ) {
    const key = `${driver.truckId}:${driver.trailerId ?? "none"}`;
    if (!unique.has(key)) {
      unique.set(key, {
        id: `direct:${key}`,
        truckId: driver.truckId,
        truckUnitNumber: driver.truck.unitNumber,
        trailerId: driver.trailerId,
        trailerUnitNumber: driver.trailer?.unitNumber ?? null,
        tripId: null,
        equipmentType: driver.trailer
          ? inferPtiEquipmentType(driver.trailer.trailerType)
          : fallbackType,
      });
    }
  }
  return [...unique.values()];
}

/**
 * WHY assignedPtiEquipment came back empty for this driver — read by
 * pti-queries.ts ONLY once equipmentOptions is already known to be empty.
 *
 * Since the 2026-09-08 ruling ("PTI is when a driver inspects his truck and
 * trailer") work is no longer a term in the predicate, so there is exactly one
 * explanation left and no query is needed to find it: the driver's profile rig
 * is unusable. That covers every branch assignedPtiEquipment can refuse on —
 * no truck linked, an archived or non-Active truck, or a linked trailer that is
 * itself archived or non-Active — and all three are the same dispatch fix.
 *
 * 2026-09-09: the next reason WAS earned. A rig grounded by an OutOfService
 * PTI defect is set to Truck/Trailer.status = "OutOfService" by submitPti and
 * therefore falls out of `assignedPtiEquipment` upstream — which is exactly
 * the dead end C-26 names: the driver saw "no rig assigned" and had no way to
 * learn that the SHOP, not dispatch, is the fix. So this is now a query, run
 * only on the already-empty path: a linked but grounded unit reports
 * `unit_out_of_service`; everything else is still `no_truck_linked`.
 */
export async function ptiEquipmentEmptyReason(
  actor: MobileContext,
  tx: Db
): Promise<PtiEquipmentEmptyReason> {
  if (!actor.driverId) return "no_truck_linked";
  const driver = await tx.driver.findFirst({
    where: { id: actor.driverId, orgId: actor.orgId },
    select: {
      truck: { select: { status: true, archivedAt: true } },
      trailer: { select: { status: true, archivedAt: true } },
    },
  });
  const grounded =
    (driver?.truck?.archivedAt === null && driver.truck.status === "OutOfService") ||
    (driver?.trailer?.archivedAt === null && driver.trailer.status === "OutOfService");
  return grounded ? "unit_out_of_service" : "no_truck_linked";
}

export async function ptiEquipmentOptions(
  assigned: readonly AssignedPtiEquipment[],
  templateIds: ReadonlyMap<PtiEquipmentType, string>,
): Promise<MobilePtiEquipmentOption[]> {
  return assigned.flatMap((option) => {
    const templateId = templateIds.get(option.equipmentType);
    return templateId
      ? [{ ...option, templateId, label: optionLabel(option) }]
      : [];
  });
}

export interface SelectedPtiEquipment {
  truckId: string;
  truckLabelSnapshot: string;
  trailerId: string | null;
  trailerLabelSnapshot: string | null;
  tripId: string | null;
  equipmentType: PtiEquipmentType;
}

/** Authoritative submit-time assignment check. Exact nullable equality matters:
 * omitting a trailer or trip is not allowed to match a different rig. */
export async function resolveSelectedPtiEquipment(
  actor: MobileContext,
  selection: { truckId: string; trailerId: string | null; tripId: string | null },
  tx: Db
): Promise<SelectedPtiEquipment | null> {
  // This is the shared authorization boundary for both the upload-saving
  // preflight and the authoritative submit transaction. Lock first and then
  // re-run the assignment/status query: load assignment uses these exact
  // org-scoped keys, so it cannot commit an Active-based assignment while an
  // OutOfService PTI is grounding the same asset (or vice versa).
  await lockFleetAssetsForAssignment(tx, actor.orgId, selection);
  const assigned = await assignedPtiEquipment(actor, tx);
  const selected = assigned.find(
    (option) =>
      option.truckId === selection.truckId &&
      option.trailerId === selection.trailerId &&
      option.tripId === selection.tripId
  );
  return selected
    ? {
        truckId: selected.truckId,
        truckLabelSnapshot: selected.truckUnitNumber,
        trailerId: selected.trailerId,
        trailerLabelSnapshot: selected.trailerUnitNumber,
        tripId: selected.tripId,
        equipmentType: selected.equipmentType,
      }
    : null;
}
