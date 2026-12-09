/** Pure plan for the required two-phase TripStop reorder. */
import type { TripMovementPlan, TripStopPlan } from "./types";

export const TRIP_STOP_PARK_OFFSET = 1_000_000;
const POSTGRES_INTEGER_MAX = 2_147_483_647;

export type StopOrderErrorCode =
  | "duplicate_current_id"
  | "duplicate_current_sequence"
  | "invalid_current_sequence"
  | "duplicate_requested_id"
  | "not_a_permutation"
  | "park_overflow";

export class StopOrderError extends Error {
  constructor(readonly code: StopOrderErrorCode, message: string) {
    super(message);
    this.name = "StopOrderError";
  }
}

export interface ParkedStopWrite {
  stopId: string;
  fromSequence: number;
  parkedSequence: number;
}

export interface FinalStopWrite {
  stopId: string;
  sequence: number;
}

export interface StopReorderPlan {
  changed: boolean;
  parkOffset: typeof TRIP_STOP_PARK_OFFSET;
  parkWrites: ParkedStopWrite[];
  finalWrites: FinalStopWrite[];
}

/** Client-safe intent helper shared by drag, keyboard, and arrow controls. */
export function moveStopToIndex(
  orderedIds: readonly string[],
  activeId: string,
  targetIndex: number
): string[] {
  const from = orderedIds.indexOf(activeId);
  if (from < 0 || !Number.isSafeInteger(targetIndex)) return [...orderedIds];
  const bounded = Math.max(0, Math.min(orderedIds.length - 1, targetIndex));
  if (from === bounded) return [...orderedIds];
  const next = [...orderedIds];
  next.splice(from, 1);
  next.splice(bounded, 0, activeId);
  return next;
}

export interface TripStopDependencyViolation {
  movementId: string;
  vehicleId: string;
  pickupStopId: string;
  deliveryStopId: string;
}

/** Client-side preflight for the same dependency the server always re-proves. */
export function tripStopDependencyViolation(
  orderedIds: readonly string[],
  movements: readonly TripMovementPlan[]
): TripStopDependencyViolation | null {
  const position = new Map(orderedIds.map((id, index) => [id, index]));
  for (const movement of movements) {
    if (movement.removedAt != null) continue;
    const pickup = position.get(movement.pickupStopId);
    const delivery = position.get(movement.deliveryStopId);
    if (pickup != null && delivery != null && pickup >= delivery) {
      return {
        movementId: movement.id,
        vehicleId: movement.vehicleId,
        pickupStopId: movement.pickupStopId,
        deliveryStopId: movement.deliveryStopId,
      };
    }
  }
  return null;
}

export function canMoveTripStop(
  orderedIds: readonly string[],
  movements: readonly TripMovementPlan[],
  activeId: string,
  targetIndex: number
): boolean {
  return tripStopDependencyViolation(
    moveStopToIndex(orderedIds, activeId, targetIndex),
    movements
  ) == null;
}

/**
 * Validate an exact permutation and return the park-then-write operations.
 * Server code executes phase 1 as one scoped UPDATE inside the trip lock, then
 * performs `finalWrites` in order. It must not execute final writes alone.
 */
export function planStopReorder(
  currentStops: readonly Pick<TripStopPlan, "id" | "sequence">[],
  requestedOrderIds: readonly string[]
): StopReorderPlan {
  const currentIds = new Set<string>();
  const currentSequences = new Set<number>();
  for (const stop of currentStops) {
    if (currentIds.has(stop.id)) {
      throw new StopOrderError("duplicate_current_id", `Current stop ${stop.id} appears twice`);
    }
    if (!Number.isSafeInteger(stop.sequence) || stop.sequence < 1) {
      throw new StopOrderError(
        "invalid_current_sequence",
        `Current stop ${stop.id} has invalid sequence ${stop.sequence}`
      );
    }
    if (currentSequences.has(stop.sequence)) {
      throw new StopOrderError(
        "duplicate_current_sequence",
        `Current sequence ${stop.sequence} appears twice`
      );
    }
    if (stop.sequence > POSTGRES_INTEGER_MAX - TRIP_STOP_PARK_OFFSET) {
      throw new StopOrderError(
        "park_overflow",
        `Current stop ${stop.id} cannot be parked within PostgreSQL INTEGER range`
      );
    }
    currentIds.add(stop.id);
    currentSequences.add(stop.sequence);
  }

  const requestedIds = new Set(requestedOrderIds);
  if (requestedIds.size !== requestedOrderIds.length) {
    throw new StopOrderError("duplicate_requested_id", "Requested stop order contains duplicates");
  }
  if (
    requestedOrderIds.length !== currentStops.length ||
    requestedOrderIds.some((id) => !currentIds.has(id))
  ) {
    throw new StopOrderError(
      "not_a_permutation",
      "Requested stop order must contain every current stop exactly once"
    );
  }

  const orderedCurrent = [...currentStops].sort(
    (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id)
  );
  const changed = orderedCurrent.some((stop, index) => stop.id !== requestedOrderIds[index]);
  if (!changed) {
    return { changed: false, parkOffset: TRIP_STOP_PARK_OFFSET, parkWrites: [], finalWrites: [] };
  }

  return {
    changed: true,
    parkOffset: TRIP_STOP_PARK_OFFSET,
    parkWrites: orderedCurrent.map((stop) => ({
      stopId: stop.id,
      fromSequence: stop.sequence,
      parkedSequence: stop.sequence + TRIP_STOP_PARK_OFFSET,
    })),
    finalWrites: requestedOrderIds.map((stopId, index) => ({ stopId, sequence: index + 1 })),
  };
}
