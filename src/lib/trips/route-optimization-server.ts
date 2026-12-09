import "server-only";

import { analyzeTripCapacity } from "./capacity";
import {
  MAPBOX_ROUTE_TIMEOUT_MS,
  MAX_MAPBOX_COORDINATES,
  mapboxDurationMatrix,
} from "./mapbox-navigation-server";
import type { TripRouteOptimizationPreview } from "./route-plan";
import { TripRoutePlanError } from "./route-plan-error";
import {
  calculateRoutableTripRoutePlan,
  routableTripRoutePoints,
  type TripRouteSource,
} from "./route-plan-server";
import {
  optimizeRoutePointOrder,
  RouteOptimizationError,
} from "./route-optimization";

export async function calculateTripRouteOptimization(
  source: TripRouteSource,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<TripRouteOptimizationPreview> {
  if (source.status !== "Planning") {
    throw new TripRoutePlanError(
      "trip_route_not_planning",
      "Only a planning Trip can accept a new stop order."
    );
  }
  const routable = routableTripRoutePoints(source);
  if ("incomplete" in routable) {
    throw new TripRoutePlanError(
      "trip_route_optimization_impossible",
      routable.incomplete.reason === "coordinates_missing"
        ? "Add exact coordinates for every stop before asking for a better order."
        : "Add at least two route points before asking for a better order."
    );
  }
  if (routable.points.length > MAX_MAPBOX_COORDINATES) {
    throw new TripRoutePlanError(
      "trip_route_optimization_too_large",
      `Route suggestions currently support up to ${MAX_MAPBOX_COORDINATES} points.`
    );
  }
  const currentStopIds = routable.points
    .filter(({ kind }) => kind === "stop")
    .map(({ id }) => id);
  if (
    currentStopIds.length !== source.allStopIds.length ||
    currentStopIds.some((id, index) => id !== source.allStopIds[index])
  ) {
    throw new TripRoutePlanError(
      "trip_route_optimization_impossible",
      "Resolve cancelled or skipped planning stops before applying a route suggestion."
    );
  }
  if (source.capacity.capacityStatus === "invalid") {
    throw new TripRoutePlanError(
      "trip_route_optimization_impossible",
      "Resolve the current movement-plan issue before changing the stop order."
    );
  }

  const optimizationSignal = AbortSignal.any([
    AbortSignal.timeout(MAPBOX_ROUTE_TIMEOUT_MS),
    ...(requestSignal ? [requestSignal] : []),
  ]);
  const durations = await mapboxDurationMatrix(
    routable.points,
    fetcher,
    optimizationSignal
  );
  let result;
  try {
    result = optimizeRoutePointOrder(
      routable.points,
      durations,
      source.movements.map((movement) => ({
        beforePointId: movement.pickupStopId,
        afterPointId: movement.deliveryStopId,
      }))
    );
  } catch (error) {
    if (!(error instanceof RouteOptimizationError)) throw error;
    throw new TripRoutePlanError(
      "trip_route_optimization_impossible",
      "No faster reachable stop order preserves every pickup and delivery."
    );
  }
  let stopSequence = 0;
  const suggestedPoints = result.points.map((point) =>
    point.kind === "stop"
      ? { ...point, sequence: ++stopSequence }
      : point.kind === "start-anchor"
        ? { ...point, sequence: 0 }
        : { ...point, sequence: currentStopIds.length + 1 }
  );
  const suggestedStopIds = suggestedPoints
    .filter(({ kind }) => kind === "stop")
    .map(({ id }) => id);
  const suggestedCapacity = analyzeTripCapacity(
    suggestedStopIds.map((id, index) => ({ id, sequence: index + 1 })),
    source.movements,
    source.nominalCapacity
  );
  if (suggestedCapacity.capacityStatus === "invalid") {
    throw new TripRoutePlanError(
      "trip_route_optimization_impossible",
      "The suggested order would break a pickup or delivery dependency."
    );
  }
  const suggested = await calculateRoutableTripRoutePlan(
    source,
    suggestedPoints,
    suggestedCapacity,
    fetcher,
    optimizationSignal
  );
  return {
    status: "ready",
    tripId: source.tripId,
    tripVersion: source.tripVersion,
    sourceFingerprint: source.sourceFingerprint,
    changed: result.changed,
    currentStopIds,
    suggestedStopIds,
    durationSecondsBefore: result.durationSecondsBefore,
    durationSecondsAfter: result.durationSecondsAfter,
    fixedEndpointIds: [suggestedPoints[0].id, suggestedPoints.at(-1)!.id],
    strategy: "precedence_constrained_duration",
    suggested,
  };
}
