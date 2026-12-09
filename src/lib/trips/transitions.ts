/** Pure Trip lifecycle transition table. */
import type { TripStatus } from "./vocabulary";

export const TRIP_TRANSITIONS = {
  Planning: ["Ready", "Cancelled"],
  Ready: ["Planning", "Released", "Cancelled"],
  Released: ["InProgress", "Cancelled"],
  InProgress: ["AllDelivered"],
  AllDelivered: ["Completed"],
  Completed: [],
  Cancelled: [],
} as const satisfies Record<TripStatus, readonly TripStatus[]>;

export type TripTransitionErrorCode = "same_status" | "illegal_transition";

export class TripTransitionError extends Error {
  constructor(
    readonly code: TripTransitionErrorCode,
    readonly from: TripStatus,
    readonly to: TripStatus
  ) {
    super(
      code === "same_status"
        ? `Trip is already ${from}`
        : `Trip cannot transition from ${from} to ${to}`
    );
    this.name = "TripTransitionError";
  }
}

export function allowedTripTransitions(status: TripStatus): readonly TripStatus[] {
  return TRIP_TRANSITIONS[status];
}

export function canTransitionTrip(from: TripStatus, to: TripStatus): boolean {
  return (TRIP_TRANSITIONS[from] as readonly TripStatus[]).includes(to);
}

export function assertTripTransition(from: TripStatus, to: TripStatus): void {
  if (from === to) throw new TripTransitionError("same_status", from, to);
  if (!canTransitionTrip(from, to)) {
    throw new TripTransitionError("illegal_transition", from, to);
  }
}
