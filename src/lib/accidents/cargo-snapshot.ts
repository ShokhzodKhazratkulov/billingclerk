export interface CargoVinSnapshotItem {
  vehicleId: string;
  vin: string | null;
  label: string | null;
  position: number;
}

/** Historical cargo evidence is JSON, so every reader validates the stored
 * shape instead of silently treating corrupt evidence as an empty deck. */
export function parseCargoVinSnapshot(
  value: unknown,
  accidentId: string
): CargoVinSnapshotItem[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) {
    throw new Error(`Accident ${accidentId} has an invalid cargo VIN snapshot`);
  }
  return value.map((item) => {
    if (
      item === null ||
      Array.isArray(item) ||
      typeof item !== "object" ||
      !("vehicleId" in item) ||
      typeof item.vehicleId !== "string" ||
      !("vin" in item) ||
      !(typeof item.vin === "string" || item.vin === null) ||
      !("label" in item) ||
      !(typeof item.label === "string" || item.label === null) ||
      !("position" in item) ||
      typeof item.position !== "number" ||
      !Number.isInteger(item.position)
    ) {
      throw new Error(`Accident ${accidentId} has an invalid cargo VIN snapshot`);
    }
    return {
      vehicleId: item.vehicleId,
      vin: item.vin,
      label: item.label,
      position: item.position,
    };
  });
}
