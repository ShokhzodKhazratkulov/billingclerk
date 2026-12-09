/** Pure Planning → Ready gate. Server code must re-read and call this in-lock. */
import { analyzeTripCapacity } from "./capacity";
import type {
  CapacityIssueCode,
  CapacityOverrideDisposition,
  ReadinessCheck,
  TripReadinessInput,
  TripReadinessResult,
} from "./types";

const MOVEMENT_STOP_CODES = new Set<CapacityIssueCode>([
  "duplicate_movement_id",
  "duplicate_vehicle_movement",
  "invalid_capacity_units",
  "pickup_stop_missing",
  "delivery_stop_missing",
  "movement_stop_inactive",
]);

const PICKUP_ORDER_CODES = new Set<CapacityIssueCode>([
  "duplicate_stop_id",
  "duplicate_stop_sequence",
  "invalid_stop_sequence",
  "pickup_not_before_delivery",
  "negative_onboard",
  "nonzero_final_onboard",
  "capacity_overflow",
]);

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function check(
  code: ReadinessCheck["code"],
  outcome: ReadinessCheck["outcome"],
  message: string,
  entityIds: readonly string[] = []
): ReadinessCheck {
  return { code, outcome, message, entityIds: unique(entityIds) };
}

function resourceCheck(input: TripReadinessInput): ReadinessCheck {
  const missing: string[] = [];
  const inactive: string[] = [];
  for (const [label, resource] of [
    ["driver", input.driver],
    ["truck", input.truck],
    ["trailer", input.trailer],
  ] as const) {
    if (!resource.id) missing.push(label);
    else if (resource.active !== true) inactive.push(label);
  }
  if (missing.length > 0 || inactive.length > 0) {
    const parts = [
      missing.length > 0 ? `assign ${missing.join(", ")}` : null,
      inactive.length > 0 ? `activate or replace ${inactive.join(", ")}` : null,
    ].filter((part): part is string => part != null);
    return check("resources", "blocked", parts.join("; "));
  }
  if ((input.resourceConflicts?.length ?? 0) > 0) {
    return check(
      "resources",
      "blocked",
      input.resourceConflicts?.map(({ message }) => message).join("; ") ?? "Trip resources conflict",
      input.resourceConflicts?.flatMap((conflict) => conflict.tripId ? [conflict.tripId] : [])
    );
  }
  return check("resources", "pass", "Driver, truck and trailer are assigned and active");
}

/**
 * Evaluate every Phase-0 readiness rule. This function has no authority by
 * itself: mutation services must invoke it after taking the trip advisory lock.
 */
export function evaluateTripReadiness(input: TripReadinessInput): TripReadinessResult {
  const capacity = analyzeTripCapacity(
    input.stops,
    input.movements,
    input.trailer.nominalVehicleCapacity
  );
  const checks: ReadinessCheck[] = [];
  let disposition: CapacityOverrideDisposition = "none";

  checks.push(
    input.activeLoadIds.length > 0
      ? check("loads", "pass", `${input.activeLoadIds.length} active load(s)`)
      : check("loads", "blocked", "Add at least one load before marking the trip ready")
  );

  checks.push(
    input.activePlanningCandidateIds.length > 0
      ? check(
          "planning_candidates",
          "blocked",
          "Remove, dismiss, or convert every planning candidate before marking the Trip ready",
          input.activePlanningCandidateIds
        )
      : check("planning_candidates", "pass", "No speculative planning candidates remain")
  );

  const activeVehicleIds = unique(input.activeVehicleIds);
  const activeMovements = input.movements.filter((movement) => movement.removedAt == null);
  const movementVehicleIds = activeMovements.map((movement) => movement.vehicleId);
  const missingMovements = activeVehicleIds.filter(
    (vehicleId) => !movementVehicleIds.includes(vehicleId)
  );
  const extraMovements = unique(
    movementVehicleIds.filter((vehicleId) => !activeVehicleIds.includes(vehicleId))
  );
  const movementIssues = capacity.issues.filter((entry) => MOVEMENT_STOP_CODES.has(entry.code));
  if (
    activeVehicleIds.length !== input.activeVehicleIds.length ||
    missingMovements.length > 0 ||
    extraMovements.length > 0 ||
    movementIssues.length > 0
  ) {
    checks.push(
      check(
        "movement_stops",
        "blocked",
        "Every active vehicle must have exactly one active movement with usable pickup and delivery stops",
        [
          ...missingMovements,
          ...extraMovements,
          ...movementIssues.flatMap((entry) => [entry.vehicleId, entry.movementId].filter(Boolean) as string[]),
        ]
      )
    );
  } else {
    checks.push(
      check(
        "movement_stops",
        "pass",
        `${activeVehicleIds.length} active vehicle movement(s) have pickup and delivery stops`
      )
    );
  }

  const orderIssues = capacity.issues.filter((entry) => PICKUP_ORDER_CODES.has(entry.code));
  checks.push(
    orderIssues.length > 0
      ? check(
          "pickup_order",
          "blocked",
          "Pickup must precede delivery and the onboard count must return to zero",
          orderIssues.flatMap((entry) => [entry.stopId, entry.movementId].filter(Boolean) as string[])
        )
      : check("pickup_order", "pass", "Pickup order and onboard balance are valid")
  );

  checks.push(resourceCheck(input));

  const settledLoadIds = unique(input.settledLoadIds);
  checks.push(
    settledLoadIds.length > 0
      ? check(
          "settlement",
          "blocked",
          "Remove loads whose driver earning is already settled",
          settledLoadIds
        )
      : check("settlement", "pass", "No load has already funded a settlement")
  );

  const otherTripLoadIds = unique(input.otherActiveTripLoadIds);
  checks.push(
    otherTripLoadIds.length > 0
      ? check(
          "trip_ownership",
          "blocked",
          "A load already belongs to another active trip",
          otherTripLoadIds
        )
      : check("trip_ownership", "pass", "Every load has one trip owner")
  );

  const startedWorkflowLoadIds = unique(input.startedDirectWorkflowLoadIds);
  checks.push(
    startedWorkflowLoadIds.length > 0
      ? check(
          "direct_workflow",
          "blocked",
          "A Direct Load workflow has already started",
          startedWorkflowLoadIds
        )
      : check("direct_workflow", "pass", "No Direct Load workflow has started")
  );

  const invalidCapacity = capacity.issues.some(
    (entry) => entry.code === "invalid_nominal_capacity"
  );
  const capacityExceeded = capacity.issues.some((entry) => entry.code === "capacity_exceeded");
  if (invalidCapacity) {
    checks.push(check("capacity", "blocked", "Trailer capacity must be a positive integer"));
  } else if (capacity.nominalCapacity == null) {
    checks.push(
      check("capacity", "skipped", "Capacity not evaluated because no trailer capacity is available")
    );
  } else if (capacityExceeded) {
    // A pinned override retired by a plan change is NOT a role problem. Blaming
    // the approver's role for it is how an owner reads "your role is not allowed
    // to override it" about an override their own role just granted.
    const retiredByPlanChange = input.capacityOverrideRetired === "plan_changed";
    const override = retiredByPlanChange ? null : input.capacityOverride ?? null;
    // Mirrors `canOverrideTripCapacity`: membership is the whole authorization.
    const authorized = Boolean(
      override && input.capacityOverrideRoles.some((allowed) => allowed === override.actorRole)
    );
    const reason = override?.reason?.trim() ?? "";
    if (authorized && reason.length > 0) {
      disposition = "applied";
      checks.push(
        check(
          "capacity",
          "overridden",
          `Capacity ${capacity.peakOnboard}/${capacity.nominalCapacity} overridden: ${reason}`
        )
      );
    } else if (retiredByPlanChange) {
      disposition = "plan_changed";
      checks.push(
        check(
          "capacity",
          "blocked",
          "Capacity is exceeded; the accepted override was retired when the Trip plan changed. Reopen planning and approve it again."
        )
      );
    } else if (override && !authorized) {
      disposition = "role_not_permitted";
      checks.push(
        check(
          "capacity",
          "blocked",
          `Capacity is exceeded; the ${override.actorRole} role that approved this override is not allowed to override capacity by Trip settings.`
        )
      );
    } else if (override) {
      disposition = "reason_missing";
      checks.push(
        check("capacity", "blocked", "Capacity is exceeded; an override reason is required")
      );
    } else {
      checks.push(
        check(
          "capacity",
          "blocked",
          "Capacity is exceeded; an authorized override reason is required to mark this Trip ready"
        )
      );
    }
  } else {
    checks.push(
      check(
        "capacity",
        "pass",
        `Peak onboard ${capacity.peakOnboard}/${capacity.nominalCapacity}`
      )
    );
  }

  if (input.pti.state === "not-recorded") {
    checks.push(
      input.requirePtiForRelease
        ? check("pti", "blocked", "A completed PTI is required before release")
        : check("pti", "skipped", "No PTI is recorded for this shift")
    );
  } else if (input.pti.state === "blocked") {
    checks.push(
      check(
        "pti",
        "blocked",
        "An open out-of-service PTI defect blocks release",
        input.pti.defectIds
      )
    );
  } else {
    checks.push(check("pti", "pass", "No open out-of-service PTI defect"));
  }

  const blockers = checks.filter((entry) => entry.outcome === "blocked");
  return {
    ready: blockers.length === 0,
    checks,
    blockers,
    capacity,
    capacityOverride: disposition,
  };
}
