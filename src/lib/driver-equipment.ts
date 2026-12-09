import type {
  FleetAssetAssignmentIssue,
  ResolvedFleetAssetSelection,
} from "@/lib/loads/equipment-assignment";

/** Wire normalization for profile equipment. Empty select values mean clear. */
export function normalizeDriverEquipmentSelection(input: {
  truckId?: string | null;
  trailerId?: string | null;
}): { truckId?: string | null; trailerId?: string | null } {
  return {
    ...(input.truckId !== undefined
      ? { truckId: input.truckId?.trim() ? input.truckId.trim() : null }
      : {}),
    ...(input.trailerId !== undefined
      ? { trailerId: input.trailerId?.trim() ? input.trailerId.trim() : null }
      : {}),
  };
}

/**
 * Keep legacy statement/search fields as server-derived compatibility mirrors.
 * They are never accepted from a client after driver asset links exist.
 */
export function driverEquipmentData(
  assets: ResolvedFleetAssetSelection
): Record<string, string | number | null> {
  return {
    ...(assets.truck !== undefined
      ? {
          truckId: assets.truck?.id ?? null,
          truckNumber: assets.truck?.unitNumber ?? null,
        }
      : {}),
    ...(assets.trailer !== undefined
      ? {
          trailerId: assets.trailer?.id ?? null,
          trailerType: assets.trailer
            ? (assets.trailer.enclosed ? "Enclosed" : "Open")
            : null,
          unitCount: assets.trailer?.nominalVehicleCapacity ?? null,
        }
      : {}),
  };
}

/** Load-side history fields are always copied from the assigned driver. */
export function loadEquipmentSnapshot(
  driver: { truckId?: string | null; trailerId?: string | null } | null
): { truckId: string | null; trailerId: string | null } {
  return {
    truckId: driver?.truckId ?? null,
    trailerId: driver?.trailerId ?? null,
  };
}

export function fleetAssetAssignmentMessage(
  issue: Exclude<FleetAssetAssignmentIssue, null>
): {
  status: 404 | 409;
  error: string;
} {
  switch (issue) {
    case "truck_missing":
      return { status: 404, error: "That truck no longer exists or has been retired." };
    case "trailer_missing":
      return { status: 404, error: "That trailer no longer exists or has been retired." };
    case "truck_out_of_service":
      return { status: 409, error: "That truck is out of service and cannot be assigned." };
    default:
      return { status: 409, error: "That trailer is out of service and cannot be assigned." };
  }
}
