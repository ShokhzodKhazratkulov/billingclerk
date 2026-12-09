import { normalizeVehicleCollection } from "@/lib/p6/vehicle-contract";

export { MAX_ORDER_VEHICLES, normalizeVin } from "@/lib/p6/vehicle-contract";

export interface LegacyVehicleFields {
  vehicleInfo: string | null;
  vin: string | null;
  vehicleType: string | null;
  vehicleColor: string | null;
  vehicleWeight: string | null;
  vehicleDimensions: string | null;
  vehicleLotNumber: string | null;
}

export interface LegacyVehicleRow {
  position: number;
  vehicleInfo: string | null;
  rawVin: string | null;
  normalizedVin: string | null;
  vehicleType: string | null;
  vehicleColor: string | null;
  vehicleWeight: string | null;
  vehicleDimensions: string | null;
  vehicleLotNumber: string | null;
  source: "legacy-flat" | "legacy-count-placeholder";
  needsReview: boolean;
}

export function legacyVehicleRows(
  count: number,
  fields: LegacyVehicleFields,
  loadNeedsReview: boolean
): LegacyVehicleRow[] {
  return normalizeVehicleCollection({
    legacyVehicleCount: count,
    legacyFields: { ...fields, rawVin: fields.vin },
    source: "legacy-flat",
    needsReview: loadNeedsReview,
  }) as LegacyVehicleRow[];
}
