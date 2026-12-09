export interface EquipmentLink {
  truckId: string | null;
  trailerId: string | null;
  truck: { id: string; unitNumber: string } | null;
  trailer: { id: string; unitNumber: string } | null;
}

export type LoadEquipmentSource = "trip" | "driver";

export function effectiveLoadEquipmentSource(input: {
  trip?: EquipmentLink | null;
}): LoadEquipmentSource {
  return input.trip != null ? "trip" : "driver";
}

/** Trip owns a planned run; otherwise the driver's profile owns the rig. */
export function effectiveLoadEquipment(input: {
  trip?: EquipmentLink | null;
  driver?: EquipmentLink | null;
}): EquipmentLink {
  const source = input.trip ?? input.driver;
  return {
    truckId: source?.truckId ?? null,
    trailerId: source?.trailerId ?? null,
    truck: source?.truck ?? null,
    trailer: source?.trailer ?? null,
  };
}
