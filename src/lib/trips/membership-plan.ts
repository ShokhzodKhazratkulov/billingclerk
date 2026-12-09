/**
 * Pure plan for appending one real load to an existing Planning Trip.
 *
 * The current membership endpoint historically wrote only TripLoad. That made
 * the load invisible to route, capacity, and driver execution. This helper
 * keeps the persistence service honest by producing the complete stop and
 * movement append before any write is attempted.
 *
 * New pickup/delivery events are deliberately appended as a pair even when an
 * existing stop has the same address. A repeated visit to one facility is a
 * distinct work event, and silently merging it into an earlier visit can put a
 * pickup after its delivery. Dispatch may consolidate/reorder explicitly after
 * the append through the governed reorder service.
 */

export interface TripMembershipPlanLoad {
  id: string;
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
  vehicles: Array<{ id: string }>;
}

export interface TripMembershipPlannedStop {
  key: "pickup" | "delivery";
  sequence: number;
  purpose: "Pickup" | "Delivery";
  locationType: string | null;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface TripMembershipPlannedMovement {
  vehicleId: string;
  pickupStopKey: "pickup";
  deliveryStopKey: "delivery";
  capacityUnits: 1;
}

function requiredLabel(value: string, field: string): string {
  const clean = value.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error(`${field} is required`);
  return clean;
}

function optionalText(value: string | null): string | null {
  const clean = value?.trim().replace(/\s+/g, " ") ?? "";
  return clean || null;
}

export function planTripMembershipAppend(
  existingSequences: readonly number[],
  load: TripMembershipPlanLoad
): {
  stops: [TripMembershipPlannedStop, TripMembershipPlannedStop];
  movements: TripMembershipPlannedMovement[];
} {
  if (load.vehicles.length === 0) {
    throw new Error(`Load ${load.id} has no active vehicles`);
  }
  const maxSequence = existingSequences.reduce((max, sequence) => {
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      throw new RangeError(`Trip stop sequence must be a positive safe integer, got ${sequence}`);
    }
    return Math.max(max, sequence);
  }, 0);
  if (!Number.isSafeInteger(maxSequence + 2)) {
    throw new RangeError("Trip stop sequence exceeds safe integer precision");
  }
  const pickup: TripMembershipPlannedStop = {
    key: "pickup",
    sequence: maxSequence + 1,
    purpose: "Pickup",
    locationType: optionalText(load.originType),
    name: requiredLabel(load.origin, `Pickup location for load ${load.id}`),
    address: optionalText(load.originAddress),
    latitude: load.originLat,
    longitude: load.originLng,
  };
  const delivery: TripMembershipPlannedStop = {
    key: "delivery",
    sequence: maxSequence + 2,
    purpose: "Delivery",
    locationType: optionalText(load.destinationType),
    name: requiredLabel(load.destination, `Delivery location for load ${load.id}`),
    address: optionalText(load.destinationAddress),
    latitude: load.destLat,
    longitude: load.destLng,
  };
  return {
    stops: [pickup, delivery],
    movements: load.vehicles.map(({ id }) => ({
      vehicleId: id,
      pickupStopKey: "pickup",
      deliveryStopKey: "delivery",
      capacityUnits: 1,
    })),
  };
}
