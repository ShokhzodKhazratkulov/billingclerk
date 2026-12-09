/**
 * Client-safe execution-grain discriminator.
 *
 * A Load can still carry legacy per-load driver-pay/net columns while an active
 * Trip owns its execution. Those columns are not authoritative for Trip pay:
 * confirmed TripCompensation is. Consumers may keep using per-load gross for
 * commercial/AR views, but every pay or contribution surface must call this
 * predicate before reading load-grain pay/net.
 */
export interface TripExecutionMarker {
  tripId?: string | null;
  equipmentSource?: "trip" | "driver" | null;
}

export function isTripExecutedLoad(load: TripExecutionMarker): boolean {
  return (
    (typeof load.tripId === "string" && load.tripId.trim().length > 0) ||
    load.equipmentSource === "trip"
  );
}
