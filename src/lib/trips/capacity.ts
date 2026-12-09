/**
 * Pure onboard-count and trailer-capacity engine.
 *
 * Capacity is evaluated AFTER every stop. Unknown capacity is visible as
 * `skipped`; it is never coerced to zero or treated as unlimited.
 */
import type {
  CapacityAnalysis,
  CapacityIssue,
  TripMovementPlan,
  TripStopPlan,
} from "./types";

const INACTIVE_STOP_STATUSES = new Set(["Skipped", "Cancelled"]);

function issue(
  code: CapacityIssue["code"],
  message: string,
  context: Pick<CapacityIssue, "movementId" | "vehicleId" | "stopId"> = {}
): CapacityIssue {
  return { code, message, ...context };
}

function safeAdd(left: number, right: number): number | null {
  const total = left + right;
  return Number.isSafeInteger(total) ? total : null;
}

function unitsAt(values: ReadonlyMap<string, number>, stopId: string): number {
  const value = values.get(stopId);
  return value === undefined ? 0 : value;
}

/** Analyze active movements (`removedAt == null`) over the ordered stop plan. */
export function analyzeTripCapacity(
  stops: readonly TripStopPlan[],
  movements: readonly TripMovementPlan[],
  nominalCapacity: number | null
): CapacityAnalysis {
  const issues: CapacityIssue[] = [];
  const orderedStops: TripStopPlan[] = [];
  const stopById = new Map<string, TripStopPlan>();
  const sequenceOwner = new Map<number, string>();

  for (const stop of stops) {
    if (stopById.has(stop.id)) {
      issues.push(issue("duplicate_stop_id", `Stop ${stop.id} appears more than once`, { stopId: stop.id }));
      continue;
    }
    if (!Number.isSafeInteger(stop.sequence) || stop.sequence < 1) {
      issues.push(
        issue("invalid_stop_sequence", `Stop ${stop.id} has invalid sequence ${stop.sequence}`, {
          stopId: stop.id,
        })
      );
      continue;
    }
    const owner = sequenceOwner.get(stop.sequence);
    if (owner) {
      issues.push(
        issue(
          "duplicate_stop_sequence",
          `Stops ${owner} and ${stop.id} both use sequence ${stop.sequence}`,
          { stopId: stop.id }
        )
      );
      continue;
    }
    stopById.set(stop.id, stop);
    sequenceOwner.set(stop.sequence, stop.id);
    orderedStops.push(stop);
  }
  orderedStops.sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));

  const capacityIsValid =
    nominalCapacity == null || (Number.isSafeInteger(nominalCapacity) && nominalCapacity >= 1);
  if (!capacityIsValid) {
    issues.push(
      issue("invalid_nominal_capacity", `Nominal capacity must be a positive integer, got ${nominalCapacity}`)
    );
  }

  const pickupUnits = new Map<string, number>();
  const deliveryUnits = new Map<string, number>();
  const movementIds = new Set<string>();
  const vehicleIds = new Set<string>();
  const activeMovements = movements.filter((movement) => movement.removedAt == null);

  for (const movement of activeMovements) {
    if (movementIds.has(movement.id)) {
      issues.push(
        issue("duplicate_movement_id", `Movement ${movement.id} appears more than once`, {
          movementId: movement.id,
          vehicleId: movement.vehicleId,
        })
      );
      continue;
    }
    movementIds.add(movement.id);
    if (vehicleIds.has(movement.vehicleId)) {
      issues.push(
        issue(
          "duplicate_vehicle_movement",
          `Vehicle ${movement.vehicleId} has more than one active movement`,
          { movementId: movement.id, vehicleId: movement.vehicleId }
        )
      );
      continue;
    }
    vehicleIds.add(movement.vehicleId);

    if (!Number.isSafeInteger(movement.capacityUnits) || movement.capacityUnits < 1) {
      issues.push(
        issue(
          "invalid_capacity_units",
          `Movement ${movement.id} has invalid capacity units ${movement.capacityUnits}`,
          { movementId: movement.id, vehicleId: movement.vehicleId }
        )
      );
      continue;
    }

    const pickup = stopById.get(movement.pickupStopId);
    const delivery = stopById.get(movement.deliveryStopId);
    if (!pickup) {
      issues.push(
        issue("pickup_stop_missing", `Movement ${movement.id} has no pickup stop on this trip`, {
          movementId: movement.id,
          vehicleId: movement.vehicleId,
          stopId: movement.pickupStopId,
        })
      );
    }
    if (!delivery) {
      issues.push(
        issue("delivery_stop_missing", `Movement ${movement.id} has no delivery stop on this trip`, {
          movementId: movement.id,
          vehicleId: movement.vehicleId,
          stopId: movement.deliveryStopId,
        })
      );
    }
    for (const stop of [pickup, delivery]) {
      if (stop?.status && INACTIVE_STOP_STATUSES.has(stop.status)) {
        issues.push(
          issue(
            "movement_stop_inactive",
            `Movement ${movement.id} references ${stop.status.toLowerCase()} stop ${stop.id}`,
            { movementId: movement.id, vehicleId: movement.vehicleId, stopId: stop.id }
          )
        );
      }
    }
    if (pickup && delivery && pickup.sequence >= delivery.sequence) {
      issues.push(
        issue(
          "pickup_not_before_delivery",
          `Movement ${movement.id} pickup must precede delivery`,
          { movementId: movement.id, vehicleId: movement.vehicleId }
        )
      );
    }

    if (pickup) {
      const total = safeAdd(unitsAt(pickupUnits, pickup.id), movement.capacityUnits);
      if (total == null) {
        issues.push(
          issue("capacity_overflow", `Pickup units overflow at stop ${pickup.id}`, {
            movementId: movement.id,
            stopId: pickup.id,
          })
        );
      } else {
        pickupUnits.set(pickup.id, total);
      }
    }
    if (delivery) {
      const total = safeAdd(unitsAt(deliveryUnits, delivery.id), movement.capacityUnits);
      if (total == null) {
        issues.push(
          issue("capacity_overflow", `Delivery units overflow at stop ${delivery.id}`, {
            movementId: movement.id,
            stopId: delivery.id,
          })
        );
      } else {
        deliveryUnits.set(delivery.id, total);
      }
    }
  }

  let onboard = 0;
  let peakOnboard = 0;
  let overflowed = false;
  const timeline = orderedStops.map((stop) => {
    const pickedUp = unitsAt(pickupUnits, stop.id);
    const delivered = unitsAt(deliveryUnits, stop.id);
    const next = safeAdd(onboard, pickedUp - delivered);
    if (next == null) {
      overflowed = true;
      issues.push(issue("capacity_overflow", `Onboard count overflowed at stop ${stop.id}`, { stopId: stop.id }));
    } else {
      onboard = next;
    }
    if (onboard < 0) {
      issues.push(
        issue("negative_onboard", `Onboard count is ${onboard} after stop ${stop.id}`, { stopId: stop.id })
      );
    }
    peakOnboard = Math.max(peakOnboard, onboard);
    const exceedsNominalCapacity =
      capacityIsValid && nominalCapacity != null && onboard > nominalCapacity;
    if (exceedsNominalCapacity) {
      issues.push(
        issue(
          "capacity_exceeded",
          `Onboard count ${onboard} exceeds trailer capacity ${nominalCapacity} after stop ${stop.id}`,
          { stopId: stop.id }
        )
      );
    }
    return {
      stopId: stop.id,
      sequence: stop.sequence,
      pickedUpUnits: pickedUp,
      deliveredUnits: delivered,
      onboardAfter: onboard,
      exceedsNominalCapacity,
    };
  });

  if (!overflowed && onboard !== 0) {
    issues.push(issue("nonzero_final_onboard", `Final onboard count must be zero, got ${onboard}`));
  }

  const structuralIssues = issues.filter((entry) => entry.code !== "capacity_exceeded");
  const exceeded = issues.some((entry) => entry.code === "capacity_exceeded");
  const capacityStatus = !capacityIsValid || structuralIssues.length > 0
    ? "invalid"
    : nominalCapacity == null
      ? "skipped"
      : exceeded
        ? "exceeded"
        : "within";

  return {
    timeline,
    activeMovementCount: activeMovements.length,
    peakOnboard,
    finalOnboard: onboard,
    nominalCapacity,
    capacityStatus,
    issues,
  };
}
