import "server-only";

import { createHash } from "node:crypto";
import type { CapacityOverrideInput, TripReadinessInput } from "./types";

/**
 * The Trip columns that carry an accepted capacity override. Written together by
 * the Ready claim, cleared together by reopen-planning; a partial trio is read
 * as "no override" (fail closed) and is refused by
 * `Trip_capacity_override_complete_check`.
 */
export interface TripCapacityOverrideColumns {
  capacityOverrideReason: string | null;
  capacityOverrideRole: string | null;
  capacityOverridePlanDigest: string | null;
}

/** A persisted override, replayed at Release, pinned to the plan it approved. */
export interface PinnedCapacityOverride extends CapacityOverrideInput {
  planDigest: string;
}

export const CLEARED_CAPACITY_OVERRIDE: TripCapacityOverrideColumns = {
  capacityOverrideReason: null,
  capacityOverrideRole: null,
  capacityOverridePlanDigest: null,
};

export function acceptedCapacityOverride(
  reason: string,
  role: string,
  planDigest: string
): TripCapacityOverrideColumns {
  return {
    capacityOverrideReason: reason,
    capacityOverrideRole: role,
    capacityOverridePlanDigest: planDigest,
  };
}

function canonicalRows(rows: readonly unknown[]): string[] {
  return rows.map((row) => JSON.stringify(row)).sort();
}

/**
 * A stable digest of everything the capacity verdict is derived from: the
 * trailer that supplies the denominator, the manifest the units come from, and
 * the ordered stop plan the onboard count walks.
 *
 * This is deliberately WIDER than the Trip's optimistic `version`: a trailer's
 * nominal capacity and a load's vehicle set both change the capacity verdict
 * without touching the Trip row, so a version check alone would honor an
 * override that no longer describes the plan it approved.
 */
export function capacityPlanDigest(input: TripReadinessInput): string {
  const canonical = JSON.stringify({
    schema: 1,
    trailerId: input.trailer.id,
    nominalVehicleCapacity: input.trailer.nominalVehicleCapacity,
    loadIds: [...new Set(input.activeLoadIds)].sort(),
    vehicleIds: [...new Set(input.activeVehicleIds)].sort(),
    stops: canonicalRows(
      input.stops.map((stop) => [stop.id, stop.sequence, stop.status ?? null])
    ),
    movements: canonicalRows(
      input.movements
        .filter((movement) => movement.removedAt == null)
        .map((movement) => [
          movement.id,
          movement.vehicleId,
          movement.pickupStopId,
          movement.deliveryStopId,
          movement.capacityUnits,
          movement.status ?? null,
        ])
    ),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Read the pinned override back off a Trip row.
 *
 * The recorded role is returned AS STORED and is never filtered here. Dropping
 * an unrecognised role at this layer would return `null`, the evaluator would
 * see no override at all, and the refusal would degrade to the generic "the Trip
 * changed after it was marked ready" — hiding the real reason. Authorization is
 * the evaluator's single membership test against current Trip settings, which
 * fails closed for a role that is unknown, demoted, or was never eligible.
 */
export function pinnedCapacityOverride(
  row: TripCapacityOverrideColumns
): PinnedCapacityOverride | null {
  const { capacityOverrideReason, capacityOverrideRole, capacityOverridePlanDigest } = row;
  if (!capacityOverrideReason || !capacityOverrideRole || !capacityOverridePlanDigest) {
    return null;
  }
  return {
    actorRole: capacityOverrideRole,
    reason: capacityOverrideReason,
    planDigest: capacityOverridePlanDigest,
  };
}
