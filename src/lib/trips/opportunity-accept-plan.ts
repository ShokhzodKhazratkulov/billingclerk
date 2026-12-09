/** Pure translation from a prepared opportunity route into persisted Trip rows. */
import type { PreparedTripOpportunity } from "./opportunity-ranker";

export interface OpportunityExistingStop {
  id: string;
  sequence: number;
  status: string;
}

export interface OpportunityAcceptedStop {
  id: string;
  sequence: number;
  locationType: string | null;
  purpose: "Pickup" | "Delivery";
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
}

export interface OpportunityAcceptedMovement {
  vehicleId: string;
  pickupStopId: string;
  deliveryStopId: string;
  capacityUnits: 1;
}

export interface OpportunityAcceptancePlan {
  finalStopIds: string[];
  newStops: [OpportunityAcceptedStop, OpportunityAcceptedStop];
  movements: OpportunityAcceptedMovement[];
}

export class TripOpportunityAcceptancePlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TripOpportunityAcceptancePlanError";
  }
}

function uniqueIds(ids: readonly string[], label: string): void {
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length) {
    throw new TripOpportunityAcceptancePlanError(`${label} must contain unique non-empty ids`);
  }
}

function orderedExisting(stops: readonly OpportunityExistingStop[]): OpportunityExistingStop[] {
  uniqueIds(stops.map(({ id }) => id), "Existing stops");
  const sequences = new Set<number>();
  for (const stop of stops) {
    if (!Number.isSafeInteger(stop.sequence) || stop.sequence < 1 || sequences.has(stop.sequence)) {
      throw new TripOpportunityAcceptancePlanError("Existing Trip stop order is invalid");
    }
    sequences.add(stop.sequence);
  }
  return [...stops].sort(
    (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id)
  );
}

function acceptedStop(
  id: string,
  sequence: number,
  point: PreparedTripOpportunity["points"][number],
  purpose: "Pickup" | "Delivery"
): OpportunityAcceptedStop {
  if (point.latitude == null || point.longitude == null) {
    throw new TripOpportunityAcceptancePlanError(`${purpose} coordinates disappeared`);
  }
  return {
    id,
    sequence,
    locationType: null,
    purpose,
    name: point.label,
    address: point.address,
    latitude: point.latitude,
    longitude: point.longitude,
  };
}

/**
 * Preserve every historical/inactive stop and every existing relative order,
 * while injecting the prepared pickup/delivery at their reviewed active-route
 * positions. Anchors are route points, not TripStop rows, and are ignored.
 */
export function planOpportunityAcceptance(input: {
  prepared: PreparedTripOpportunity;
  existingStops: readonly OpportunityExistingStop[];
  pickupStopId: string;
  deliveryStopId: string;
}): OpportunityAcceptancePlan {
  const existing = orderedExisting(input.existingStops);
  const existingIds = new Set(existing.map(({ id }) => id));
  if (
    !input.pickupStopId ||
    !input.deliveryStopId ||
    input.pickupStopId === input.deliveryStopId ||
    existingIds.has(input.pickupStopId) ||
    existingIds.has(input.deliveryStopId)
  ) {
    throw new TripOpportunityAcceptancePlanError("New Trip stop ids are invalid");
  }
  const pickupKey = `opportunity:${input.prepared.load.loadId}:pickup`;
  const deliveryKey = `opportunity:${input.prepared.load.loadId}:delivery`;
  const routeStops = input.prepared.points.filter(({ kind }) => kind === "stop");
  const routeIds = routeStops.map(({ id }) => id);
  uniqueIds(routeIds, "Prepared route stops");
  const pickupPoint = routeStops.find(({ id }) => id === pickupKey);
  const deliveryPoint = routeStops.find(({ id }) => id === deliveryKey);
  if (!pickupPoint || !deliveryPoint || routeIds.indexOf(pickupKey) >= routeIds.indexOf(deliveryKey)) {
    throw new TripOpportunityAcceptancePlanError("Prepared pickup must precede delivery");
  }
  const activeExistingIds = routeIds.filter((id) => id !== pickupKey && id !== deliveryKey);
  if (activeExistingIds.some((id) => !existingIds.has(id))) {
    throw new TripOpportunityAcceptancePlanError("Prepared route contains a foreign Trip stop");
  }
  const activeSet = new Set(activeExistingIds);
  const currentActiveOrder = existing.filter(({ id }) => activeSet.has(id)).map(({ id }) => id);
  if (
    currentActiveOrder.length !== activeExistingIds.length ||
    currentActiveOrder.some((id, index) => id !== activeExistingIds[index])
  ) {
    throw new TripOpportunityAcceptancePlanError("Prepared route changed the existing stop order");
  }

  const finalStopIds: string[] = [];
  let cursor = 0;
  for (const routeId of routeIds) {
    if (routeId === pickupKey) {
      finalStopIds.push(input.pickupStopId);
      continue;
    }
    if (routeId === deliveryKey) {
      finalStopIds.push(input.deliveryStopId);
      continue;
    }
    while (cursor < existing.length) {
      const current = existing[cursor];
      finalStopIds.push(current.id);
      cursor += 1;
      if (current.id === routeId) break;
    }
  }
  finalStopIds.push(...existing.slice(cursor).map(({ id }) => id));
  uniqueIds(finalStopIds, "Final Trip stops");
  if (finalStopIds.length !== existing.length + 2) {
    throw new TripOpportunityAcceptancePlanError("Prepared route did not preserve every Trip stop");
  }
  const pickupSequence = finalStopIds.indexOf(input.pickupStopId) + 1;
  const deliverySequence = finalStopIds.indexOf(input.deliveryStopId) + 1;
  return {
    finalStopIds,
    newStops: [
      acceptedStop(input.pickupStopId, pickupSequence, pickupPoint, "Pickup"),
      acceptedStop(input.deliveryStopId, deliverySequence, deliveryPoint, "Delivery"),
    ],
    movements: input.prepared.load.activeVehicleIds.map((vehicleId) => ({
      vehicleId,
      pickupStopId: input.pickupStopId,
      deliveryStopId: input.deliveryStopId,
      capacityUnits: 1,
    })),
  };
}
