/** Client/server-safe P6 Vehicle collection contract. No server imports. */
export const MAX_ORDER_VEHICLES = 12;

/** Mirrors PUT /api/orders/[id]/vehicles; the route remains authoritative. */
export function canEditOrderVehicles(role: string | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher"].includes(role);
}

const CANONICAL_VIN = /^[A-HJ-NPR-Z0-9]{17}$/;

export interface VehicleDetailInput {
  /** Stable identity on edit; absent only for a newly added Vehicle/parser row. */
  id?: string;
  vehicleInfo?: string | null;
  rawVin?: string | null;
  vin?: string | null;
  vehicleType?: string | null;
  vehicleColor?: string | null;
  vehicleWeight?: string | null;
  vehicleDimensions?: string | null;
  vehicleLotNumber?: string | null;
}

export type VehicleSource = "legacy-flat" | "legacy-count-placeholder" | "manual" | "ocr";

export interface NormalizedVehicleInput {
  position: number;
  vehicleInfo: string | null;
  rawVin: string | null;
  normalizedVin: string | null;
  vehicleType: string | null;
  vehicleColor: string | null;
  vehicleWeight: string | null;
  vehicleDimensions: string | null;
  vehicleLotNumber: string | null;
  source: VehicleSource;
  needsReview: boolean;
}

export interface NormalizeVehicleCollectionInput {
  /** Present (even empty) means the versioned array is authoritative. */
  vehicles?: readonly VehicleDetailInput[] | null;
  declaredVehicleCount?: number | string | null;
  legacyVehicleCount?: number | string | null;
  legacyFields?: VehicleDetailInput;
  source: "manual" | "ocr" | "legacy-flat";
  needsReview?: boolean;
}

function present(value: string | null | undefined): boolean {
  return value != null && value.trim().length > 0;
}

function nullable(value: string | null | undefined): string | null {
  return value ?? null;
}

function strictCount(value: number | string | null | undefined, label: string): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "string" && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : value;
  if (!Number.isInteger(parsed) || Number(parsed) < 1 || Number(parsed) > MAX_ORDER_VEHICLES) {
    throw new RangeError(`${label} must be an integer between 1 and ${MAX_ORDER_VEHICLES}`);
  }
  return Number(parsed);
}

export function normalizeVin(rawVin: string | null | undefined): string | null {
  if (!present(rawVin)) return null;
  const normalized = rawVin!.trim().toUpperCase();
  return CANONICAL_VIN.test(normalized) ? normalized : null;
}

/** Repeated full VINs identify the same vehicle; unknown/partial VINs remain reviewable. */
export function duplicateVinPositions(vehicles: readonly VehicleDetailInput[]): number[] {
  const seen = new Map<string, number>();
  const duplicates = new Set<number>();
  vehicles.forEach((vehicle, index) => {
    const vin = normalizeVin(vehicle.rawVin ?? vehicle.vin);
    if (!vin) return;
    const first = seen.get(vin);
    if (first !== undefined) { duplicates.add(first); duplicates.add(index); }
    else seen.set(vin, index);
  });
  return [...duplicates];
}

export function hasVehicleDetail(vehicle: VehicleDetailInput): boolean {
  return [
    vehicle.vehicleInfo,
    vehicle.rawVin ?? vehicle.vin,
    vehicle.vehicleType,
    vehicle.vehicleColor,
    vehicle.vehicleWeight,
    vehicle.vehicleDimensions,
    vehicle.vehicleLotNumber,
  ].some(present);
}

/**
 * Converts either a v2 Vehicle array or one legacy flat tuple into an honest,
 * ordered collection. Unknown positions become placeholders; facts are never
 * cloned or truncated. Duplicate canonical VINs retain raw text but remain
 * unnormalized so the database uniqueness rule cannot arbitrarily bless one.
 */
export function normalizeVehicleCollection(
  input: NormalizeVehicleCollectionInput
): NormalizedVehicleInput[] {
  const hasVersionedArray = Array.isArray(input.vehicles);
  const details: VehicleDetailInput[] = hasVersionedArray
    ? [...(input.vehicles ?? [])]
    : [input.legacyFields ?? {}];
  const declared = strictCount(input.declaredVehicleCount, "declaredVehicleCount");
  const legacyCount = strictCount(input.legacyVehicleCount, "vehicleCount");
  const desiredCount = Math.max(details.length, declared ?? legacyCount ?? 1, 1);
  if (desiredCount > MAX_ORDER_VEHICLES) {
    throw new RangeError(`Vehicle collection cannot exceed ${MAX_ORDER_VEHICLES}`);
  }

  const candidates = details.map((vehicle) => normalizeVin(vehicle.rawVin ?? vehicle.vin));
  const candidateCounts = new Map<string, number>();
  for (const candidate of candidates) {
    if (candidate) candidateCounts.set(candidate, (candidateCounts.get(candidate) ?? 0) + 1);
  }
  const countMismatch = declared != null && declared !== details.length;

  const rows: NormalizedVehicleInput[] = details.map((vehicle, index) => {
    const rawVin = nullable(vehicle.rawVin ?? vehicle.vin);
    const candidate = candidates[index];
    const duplicateVin = candidate != null && (candidateCounts.get(candidate) ?? 0) > 1;
    const hasDetail = hasVehicleDetail(vehicle);
    const invalidObservedVin = present(rawVin) && candidate == null;
    return {
      position: index + 1,
      vehicleInfo: nullable(vehicle.vehicleInfo),
      rawVin,
      normalizedVin: duplicateVin ? null : candidate,
      vehicleType: nullable(vehicle.vehicleType),
      vehicleColor: nullable(vehicle.vehicleColor),
      vehicleWeight: nullable(vehicle.vehicleWeight),
      vehicleDimensions: nullable(vehicle.vehicleDimensions),
      vehicleLotNumber: nullable(vehicle.vehicleLotNumber),
      source: hasDetail ? input.source : "legacy-count-placeholder",
      needsReview:
        input.needsReview === true || !hasDetail || invalidObservedVin || duplicateVin || countMismatch,
    };
  });

  for (let position = rows.length + 1; position <= desiredCount; position += 1) {
    rows.push({
      position,
      vehicleInfo: null,
      rawVin: null,
      normalizedVin: null,
      vehicleType: null,
      vehicleColor: null,
      vehicleWeight: null,
      vehicleDimensions: null,
      vehicleLotNumber: null,
      source: "legacy-count-placeholder",
      needsReview: true,
    });
  }
  return rows;
}

/** Raw VIN claims in stable Vehicle order for local document verification. */
export function vehicleVinClaims(input: {
  vehicles?: readonly VehicleDetailInput[] | null;
  legacyVin?: string | null;
}): Array<string | null> {
  return Array.isArray(input.vehicles)
    ? input.vehicles.map((vehicle) => nullable(vehicle.rawVin ?? vehicle.vin))
    : [input.legacyVin ?? null];
}

export function parsedVehicleVerificationFields(input: {
  schemaVersion?: number;
  vehicles?: readonly VehicleDetailInput[] | null;
  declaredVehicleCount?: number | null;
  legacyVin?: string | null;
}): {
  vins?: Array<string | null>;
  declaredVehicleCount?: number | null;
  vehicleDetailCount?: number;
} {
  if (input.schemaVersion !== 2 && !Array.isArray(input.vehicles)) return {};
  const vehicles = input.vehicles ?? [];
  return {
    vins: vehicleVinClaims({ vehicles, legacyVin: input.legacyVin }),
    declaredVehicleCount: input.declaredVehicleCount ?? null,
    vehicleDetailCount: vehicles.length,
  };
}
