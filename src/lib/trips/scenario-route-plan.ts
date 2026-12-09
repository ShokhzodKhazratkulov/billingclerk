/** Pure point, capacity, routed-economics, and baseline-delta planning. */
import { MoneyError, type Cents } from "@/lib/money";
import { analyzeTripCapacity } from "./capacity";
import {
  calculateTripCompensation,
  TripCompensationError,
} from "./compensation";
import {
  analyzeRoutedTrip,
  moneyPerMileCents,
  type RoutableTripRoutePoint,
  type RoutedTripLegInput,
  type TripRouteMissingPoint,
  type TripRoutePoint,
} from "./route-plan";
import type {
  TripScenarioCapacityUnavailableReason,
  TripScenarioContributionUnavailableReason,
  TripScenarioRouteDelta,
  TripScenarioRouteIncomplete,
  TripScenarioRouteReady,
  TripScenarioRouteScope,
  TripScenarioRoutedEconomics,
  TripScenarioYieldUnavailableReason,
} from "./scenario-route-contract";
import type {
  TripScenarioPayStatus,
  TripScenarioPreview,
  TripScenarioSourceRef,
} from "./scenario-contract";
import type {
  CapacityAnalysis,
  TripCompensationPolicyInput,
  TripMovementPlan,
} from "./types";

export interface PreparedTripScenarioRoute {
  scope: TripScenarioRouteScope;
  points: TripRoutePoint[];
  capacity: CapacityAnalysis;
  grossCents: Cents | null;
  loadCount: number;
  vehicleCount: number;
  stopCount: number;
}

function sourceId(source: TripScenarioSourceRef): string {
  return source.kind === "booked"
    ? source.loadId
    : `candidate:${source.candidateId}`;
}

function pointAddress(stop: TripScenarioPreview["plan"]["stops"][number]): string | null {
  const locality = [stop.city, stop.state].filter(Boolean).join(" ");
  const value = [stop.address, locality].filter(Boolean).join(", ").trim();
  return value || null;
}

function capacityUnavailableReason(
  analysis: CapacityAnalysis
): TripScenarioCapacityUnavailableReason | null {
  if (analysis.capacityStatus === "skipped") return "nominal_capacity_missing";
  if (analysis.capacityStatus === "exceeded") return "capacity_exceeded";
  if (analysis.capacityStatus === "invalid") return "capacity_plan_invalid";
  return null;
}

function selectedMovements(
  preview: TripScenarioPreview,
  scope: TripScenarioRouteScope
) {
  return scope === "scenario"
    ? preview.plan.movements
    : preview.plan.movements.filter(({ source }) => source.kind === "booked");
}

export function prepareTripScenarioRoute(
  preview: TripScenarioPreview,
  scope: TripScenarioRouteScope
): PreparedTripScenarioRoute {
  const movements = selectedMovements(preview, scope);
  const stopKeys = new Set(
    movements.flatMap(({ pickupStopKey, deliveryStopKey }) => [
      pickupStopKey,
      deliveryStopKey,
    ])
  );
  const stops = preview.plan.stops.filter(({ key }) => stopKeys.has(key));
  const points: TripRoutePoint[] = stops.map((stop, index) => ({
    id: stop.key,
    kind: "stop",
    sequence: index + 1,
    label: stop.name,
    address: pointAddress(stop),
    purpose: stop.purpose,
    latitude: stop.latitude,
    longitude: stop.longitude,
    loadIds: stop.sourceRefs
      .filter((source) => scope === "scenario" || source.kind === "booked")
      .map(sourceId)
      .sort(),
  }));
  const movementPlans: TripMovementPlan[] = movements.map((movement, index) => ({
    id: `${scope}:movement:${index + 1}`,
    vehicleId: movement.vehicleKey,
    pickupStopId: movement.pickupStopKey,
    deliveryStopId: movement.deliveryStopKey,
    capacityUnits: movement.capacityUnits,
    removedAt: null,
  }));
  const capacity = scope === "scenario"
    ? preview.plan.capacity
    : analyzeTripCapacity(
        points.map(({ id, sequence }) => ({ id, sequence })),
        movementPlans,
        preview.resources.nominalVehicleCapacity
      );
  return {
    scope,
    points,
    capacity,
    grossCents: scope === "scenario"
      ? preview.economics.grossCents
      : preview.economics.bookedGrossCents,
    loadCount: scope === "scenario"
      ? preview.plan.bookedLoadCount + preview.plan.candidateCount
      : preview.plan.bookedLoadCount,
    vehicleCount: movements.length,
    stopCount: points.length,
  };
}

export function routableScenarioPoints(prepared: PreparedTripScenarioRoute):
  | { points: RoutableTripRoutePoint[] }
  | {
      reason: TripScenarioRouteIncomplete["reason"];
      missingPoints: TripRouteMissingPoint[];
    } {
  const missingPoints = prepared.points.flatMap((point): TripRouteMissingPoint[] =>
    point.latitude == null || point.longitude == null
      ? [{
          id: point.id,
          label: point.label,
          kind: point.kind,
          loadIds: point.loadIds,
          reason: "coordinates_missing",
        }]
      : []
  );
  if (missingPoints.length > 0) {
    return { reason: "coordinates_missing", missingPoints };
  }
  if (prepared.points.length < 2) {
    return { reason: "not_enough_points", missingPoints: [] };
  }
  return { points: prepared.points as RoutableTripRoutePoint[] };
}

function payProjection(input: {
  prepared: PreparedTripScenarioRoute;
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
  totalMiles: number | null;
}): Pick<
  TripScenarioRoutedEconomics,
  "projectedDriverPayCents" | "projectedContributionCents" | "payBasis" | "payStatus"
> {
  const { prepared } = input;
  if (prepared.grossCents == null) {
    return {
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payBasis: input.policy?.basis ?? null,
      payStatus: "gross_incomplete",
    };
  }
  if (!input.driverPayEnabled) {
    return {
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payBasis: null,
      payStatus: "driver_pay_disabled",
    };
  }
  if (!input.policy) {
    return {
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payBasis: null,
      payStatus: "policy_missing",
    };
  }
  try {
    const result = calculateTripCompensation(input.policy, {
      grossBasisCents: prepared.grossCents,
      loadCount: prepared.loadCount,
      vehicleCount: prepared.vehicleCount,
      mileageBasisMiles: input.totalMiles,
      stopCount: prepared.stopCount,
    });
    return {
      projectedDriverPayCents: result.driverPayCents,
      projectedContributionCents: result.contributionCents,
      payBasis: result.basis,
      payStatus: "ready",
    };
  } catch (error) {
    if (!(error instanceof TripCompensationError)) throw error;
    const payStatus: TripScenarioPayStatus =
      error.code === "mileage_missing"
        ? "route_miles_required"
        : error.code === "manual_pay_missing"
          ? "manual_pay_required"
          : error.code === "policy_not_found"
            ? "policy_missing"
            : "policy_invalid";
    return {
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payBasis: input.policy.basis,
      payStatus,
    };
  }
}

function routedEconomics(input: {
  prepared: PreparedTripScenarioRoute;
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
  totalDistanceMeters: number | null;
  totalMiles: number | null;
}): TripScenarioRoutedEconomics {
  const pay = payProjection(input);
  const routeIncomplete = input.totalDistanceMeters == null;
  const zeroDistance = input.totalDistanceMeters === 0;
  const grossPerMileUnavailableReason: TripScenarioYieldUnavailableReason | null =
    input.prepared.grossCents == null
      ? "gross_incomplete"
      : routeIncomplete
        ? "route_incomplete"
        : zeroDistance
          ? "zero_distance"
          : null;
  const contributionPerMileUnavailableReason:
    | TripScenarioContributionUnavailableReason
    | null = pay.payStatus !== "ready" && pay.payStatus !== "route_miles_required"
      ? pay.payStatus
      : routeIncomplete
        ? "route_incomplete"
        : pay.payStatus !== "ready"
          ? pay.payStatus
          : zeroDistance
            ? "zero_distance"
            : null;
  return {
    grossCents: input.prepared.grossCents,
    ...pay,
    grossPerMileCents: grossPerMileUnavailableReason == null
      ? moneyPerMileCents(input.prepared.grossCents, input.totalDistanceMeters as number)
      : null,
    contributionPerMileCents: contributionPerMileUnavailableReason == null
      ? moneyPerMileCents(
          pay.projectedContributionCents,
          input.totalDistanceMeters as number,
          true
        )
      : null,
    grossPerMileUnavailableReason,
    contributionPerMileUnavailableReason,
  };
}

export function incompleteTripScenarioRoute(
  prepared: PreparedTripScenarioRoute,
  driverPayEnabled: boolean,
  policy: TripCompensationPolicyInput | null
): TripScenarioRouteIncomplete | null {
  const routable = routableScenarioPoints(prepared);
  if ("points" in routable) return null;
  return {
    status: "incomplete",
    scope: prepared.scope,
    points: prepared.points,
    missingPoints: routable.missingPoints,
    reason: routable.reason,
    metrics: null,
    capacity: {
      analysis: prepared.capacity,
      utilizationUnavailableReason:
        capacityUnavailableReason(prepared.capacity) ?? "route_incomplete",
    },
    economics: routedEconomics({
      prepared,
      driverPayEnabled,
      policy,
      totalDistanceMeters: null,
      totalMiles: null,
    }),
  };
}

export function readyTripScenarioRoute(input: {
  prepared: PreparedTripScenarioRoute;
  routedLegs: readonly RoutedTripLegInput[];
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
}): TripScenarioRouteReady {
  const routable = routableScenarioPoints(input.prepared);
  if (!("points" in routable)) {
    throw new MoneyError("Cannot build a ready scenario route from incomplete points");
  }
  const analyzed = analyzeRoutedTrip(input.routedLegs, input.prepared.capacity);
  const utilizationUnavailableReason =
    capacityUnavailableReason(input.prepared.capacity) ??
    (analyzed.metrics.capacityUtilizationBps == null ? "zero_distance" : null);
  return {
    status: "ready",
    scope: input.prepared.scope,
    provider: "mapbox",
    profile: "mapbox/driving",
    points: routable.points,
    missingPoints: [],
    legs: analyzed.legs,
    metrics: analyzed.metrics,
    capacity: {
      analysis: input.prepared.capacity,
      utilizationUnavailableReason,
    },
    economics: routedEconomics({
      prepared: input.prepared,
      driverPayEnabled: input.driverPayEnabled,
      policy: input.policy,
      totalDistanceMeters: analyzed.metrics.totalDistanceMeters,
      totalMiles: analyzed.metrics.totalMiles,
    }),
  };
}

function safeDifference(left: number, right: number, label: string): number {
  const result = left - right;
  if (!Number.isSafeInteger(result)) {
    throw new MoneyError(`${label} delta exceeds safe integer precision`);
  }
  return result;
}

function payDeltaReason(
  scenario: TripScenarioRoutedEconomics,
  baseline: TripScenarioRoutedEconomics
): Exclude<TripScenarioPayStatus, "ready"> | null {
  if (scenario.payStatus !== "ready") return scenario.payStatus;
  if (baseline.payStatus !== "ready") return baseline.payStatus;
  if (
    scenario.projectedDriverPayCents == null ||
    baseline.projectedDriverPayCents == null ||
    scenario.projectedContributionCents == null ||
    baseline.projectedContributionCents == null
  ) {
    return "policy_invalid";
  }
  return null;
}

export function tripScenarioRouteDelta(
  scenario: TripScenarioRouteReady,
  baseline: TripScenarioRouteReady
): TripScenarioRouteDelta {
  const capacityReason = scenario.capacity.utilizationUnavailableReason ??
    baseline.capacity.utilizationUnavailableReason ??
    (scenario.metrics.capacityUtilizationBps == null ||
    baseline.metrics.capacityUtilizationBps == null
      ? "zero_distance"
      : null);
  const payReason = payDeltaReason(scenario.economics, baseline.economics);
  const grossReason = scenario.economics.grossCents == null ||
    baseline.economics.grossCents == null
    ? "gross_incomplete"
    : null;
  const grossPerMileReason = scenario.economics.grossPerMileUnavailableReason ??
    baseline.economics.grossPerMileUnavailableReason ??
    (scenario.economics.grossPerMileCents == null ||
    baseline.economics.grossPerMileCents == null
      ? "zero_distance"
      : null);
  const contributionPerMileReason =
    scenario.economics.contributionPerMileUnavailableReason ??
    baseline.economics.contributionPerMileUnavailableReason ??
    (scenario.economics.contributionPerMileCents == null ||
    baseline.economics.contributionPerMileCents == null
      ? "zero_distance"
      : null);
  return {
    totalDistanceMeters: safeDifference(
      scenario.metrics.totalDistanceMeters,
      baseline.metrics.totalDistanceMeters,
      "distance"
    ),
    totalDurationSeconds: safeDifference(
      scenario.metrics.totalDurationSeconds,
      baseline.metrics.totalDurationSeconds,
      "duration"
    ),
    capacityUtilizationBps: capacityReason == null
      ? safeDifference(
          scenario.metrics.capacityUtilizationBps as number,
          baseline.metrics.capacityUtilizationBps as number,
          "capacity utilization"
        )
      : null,
    capacityUnavailableReason: capacityReason,
    grossCents: grossReason == null
      ? safeDifference(
          scenario.economics.grossCents as number,
          baseline.economics.grossCents as number,
          "gross"
        )
      : null,
    grossUnavailableReason: grossReason,
    projectedDriverPayCents: payReason == null
      ? safeDifference(
          scenario.economics.projectedDriverPayCents as number,
          baseline.economics.projectedDriverPayCents as number,
          "driver pay"
        )
      : null,
    driverPayUnavailableReason: payReason,
    projectedContributionCents: payReason == null
      ? safeDifference(
          scenario.economics.projectedContributionCents as number,
          baseline.economics.projectedContributionCents as number,
          "contribution"
        )
      : null,
    contributionUnavailableReason: payReason,
    grossPerMileCents: grossPerMileReason == null
      ? safeDifference(
          scenario.economics.grossPerMileCents as number,
          baseline.economics.grossPerMileCents as number,
          "gross per mile"
        )
      : null,
    grossPerMileUnavailableReason: grossPerMileReason,
    contributionPerMileCents: contributionPerMileReason == null
      ? safeDifference(
          scenario.economics.contributionPerMileCents as number,
          baseline.economics.contributionPerMileCents as number,
          "contribution per mile"
        )
      : null,
    contributionPerMileUnavailableReason: contributionPerMileReason,
  };
}
