/**
 * Pure driver-day → ordered Trip plan.
 *
 * ZERO-SERVER-IMPORT MODULE. The server persists this plan and the client may
 * render it, so it must never import Prisma, db, withOrg, pg, or Node APIs.
 */

export interface DriverDayPlanVehicle {
  id: string;
}

export interface DriverDayPlanLoad {
  id: string;
  loadNumber: string | null;
  boardPosition: number | null;
  origin: string;
  originAddress: string | null;
  originType: string | null;
  originLat: number | null;
  originLng: number | null;
  destination: string;
  destinationAddress: string | null;
  destinationType: string | null;
  destLat: number | null;
  destLng: number | null;
  vehicles: DriverDayPlanVehicle[];
}

export interface DriverDayPlannedStop {
  key: string;
  sequence: number;
  purpose: "Pickup" | "Delivery";
  locationType: string | null;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface DriverDayPlannedMovement {
  loadId: string;
  vehicleId: string;
  pickupStopKey: string;
  deliveryStopKey: string;
  capacityUnits: 1;
}

export interface DriverDayPlan {
  stops: DriverDayPlannedStop[];
  movements: DriverDayPlannedMovement[];
}

function clean(value: string | null | undefined): string | null {
  const normalized = value?.trim().replace(/\s+/g, " ") ?? "";
  return normalized.length > 0 ? normalized : null;
}

function exactLocationKey(purpose: "Pickup" | "Delivery", name: string, address: string | null): string {
  // "Exact" deliberately means whitespace/case normalization only. We do not
  // delete punctuation or expand abbreviations: Cranberry TWP PA and
  // Cranberry Twp, PA may be different facilities and must not be guessed into
  // one stop. Purpose stays in the key because a delivery and later pickup at
  // the same place are two ordered work events in v1.
  return `${purpose.toLowerCase()}:${(address ?? name).toLocaleLowerCase("en-US")}`;
}

function cityState(label: string): { city: string | null; state: string | null } {
  const match = /^(.*?),\s*([A-Za-z]{2})$/.exec(label);
  if (!match) return { city: null, state: null };
  return { city: clean(match[1]), state: match[2].toUpperCase() };
}

function compareLoads(left: DriverDayPlanLoad, right: DriverDayPlanLoad): number {
  if (left.boardPosition != null || right.boardPosition != null) {
    if (left.boardPosition == null) return 1;
    if (right.boardPosition == null) return -1;
    if (left.boardPosition !== right.boardPosition) return left.boardPosition - right.boardPosition;
  }
  return (left.loadNumber ?? left.id).localeCompare(right.loadNumber ?? right.id) || left.id.localeCompare(right.id);
}

export function planDriverDayTrip(inputLoads: readonly DriverDayPlanLoad[]): DriverDayPlan {
  const loads = [...inputLoads].sort(compareLoads);
  const stops: DriverDayPlannedStop[] = [];
  const stopByKey = new Map<string, DriverDayPlannedStop>();

  const ensureStop = (
    purpose: "Pickup" | "Delivery",
    load: DriverDayPlanLoad
  ): DriverDayPlannedStop => {
    const rawName = purpose === "Pickup" ? load.origin : load.destination;
    const name = clean(rawName);
    if (!name) throw new Error(`${purpose} location is required for load ${load.id}`);
    const address = clean(purpose === "Pickup" ? load.originAddress : load.destinationAddress);
    const key = exactLocationKey(purpose, name, address);
    const existing = stopByKey.get(key);
    if (existing) return existing;
    const parsed = cityState(name);
    const stop: DriverDayPlannedStop = {
      key,
      sequence: stops.length + 1,
      purpose,
      locationType: clean(purpose === "Pickup" ? load.originType : load.destinationType),
      name,
      address,
      city: parsed.city,
      state: parsed.state,
      latitude: purpose === "Pickup" ? load.originLat : load.destLat,
      longitude: purpose === "Pickup" ? load.originLng : load.destLng,
    };
    stops.push(stop);
    stopByKey.set(key, stop);
    return stop;
  };

  // All pickups first is the deterministic safe proposal. Dispatchers may then
  // interleave stops through the governed reorder service, which re-proves every
  // pickup-before-delivery and onboard-balance invariant before it writes.
  for (const load of loads) ensureStop("Pickup", load);
  for (const load of loads) ensureStop("Delivery", load);

  const movements = loads.flatMap((load) => {
    const pickup = ensureStop("Pickup", load);
    const delivery = ensureStop("Delivery", load);
    return load.vehicles.map((vehicle): DriverDayPlannedMovement => ({
      loadId: load.id,
      vehicleId: vehicle.id,
      pickupStopKey: pickup.key,
      deliveryStopKey: delivery.key,
      capacityUnits: 1,
    }));
  });
  return { stops, movements };
}
