import "server-only";

import {
  MAPBOX_DIRECTIONS_CONCURRENCY,
  MAX_MAPBOX_ROUTE_POINTS,
  mapboxDirections,
  mapboxDirectionsRequestCount,
} from "./mapbox-navigation-server";
import type {
  TripOpportunityReady,
  TripOpportunityResponse,
  TripOpportunityUnavailable,
} from "./opportunity-contract";
import {
  finalizeTripOpportunities,
  prepareTripOpportunities,
  type PreparedTripOpportunity,
  type TripOpportunityPreparation,
} from "./opportunity-ranker";
import {
  TRIP_OPPORTUNITY_EXACT_LIMIT,
  type TripOpportunitySource,
} from "./opportunity-source-server";
import type { RoutedTripLegInput } from "./route-plan";
import { TripRoutePlanError } from "./route-plan-server";

export const TRIP_OPPORTUNITY_DEADLINE_MS = 35_000;

export interface PreparedTripOpportunityEvaluation {
  source: TripOpportunitySource;
  preparation: TripOpportunityPreparation;
  shortlisted: PreparedTripOpportunity[];
  providerRequestCount: number;
}

function generatedEnvelope(source: TripOpportunitySource) {
  return {
    tripId: source.tripId,
    tripVersion: source.tripVersion,
    sourceFingerprint: source.sourceFingerprint,
    generatedAt: new Date().toISOString(),
    source: "available_haulspan_loads" as const,
    cache: "private_no_store" as const,
  };
}

export function unavailableTripOpportunityResponse(
  source: TripOpportunitySource
): TripOpportunityUnavailable {
  return {
    ...generatedEnvelope(source),
    status: "unavailable",
    provider: null,
    providerRequestCount: 0,
    blockers: source.blockers,
  };
}

export function prepareTripOpportunityEvaluation(
  source: TripOpportunitySource
): PreparedTripOpportunityEvaluation | TripOpportunityUnavailable {
  if (
    source.blockers.length > 0 ||
    !source.routablePoints ||
    !source.tripStartDay ||
    !source.tripEndDay ||
    source.route.nominalCapacity == null
  ) {
    return unavailableTripOpportunityResponse(source);
  }
  const preparation = prepareTripOpportunities({
    tripId: source.tripId,
    tripStartDay: source.tripStartDay,
    tripEndDay: source.tripEndDay,
    points: source.routablePoints,
    capacity: source.route.capacity,
    movements: source.route.movements,
    nominalCapacity: source.route.nominalCapacity,
    loads: source.loads,
    maxRoutePoints: MAX_MAPBOX_ROUTE_POINTS,
  });
  const shortlisted = preparation.prepared.slice(0, TRIP_OPPORTUNITY_EXACT_LIMIT);
  const providerRequestCount = shortlisted.length === 0
    ? 0
    : mapboxDirectionsRequestCount(source.routablePoints.length) +
      shortlisted.reduce(
        (total, candidate) => total + mapboxDirectionsRequestCount(candidate.points.length),
        0
      );
  return { source, preparation, shortlisted, providerRequestCount };
}

function readyWithoutProvider(
  prepared: PreparedTripOpportunityEvaluation
): TripOpportunityReady {
  return {
    ...generatedEnvelope(prepared.source),
    status: "ready",
    provider: null,
    providerRequestCount: 0,
    baseline: null,
    pool: {
      consideredCount: prepared.source.loads.length,
      eligibleCount: prepared.preparation.eligibleCount,
      excludedCount: prepared.preparation.excluded.length,
      exactEvaluatedCount: 0,
      exactCandidateLimit: TRIP_OPPORTUNITY_EXACT_LIMIT,
      truncated: prepared.source.poolTruncated,
    },
    opportunities: [],
    excluded: prepared.preparation.excluded,
  };
}

async function routeCandidates(
  candidates: readonly PreparedTripOpportunity[],
  fetcher: typeof fetch,
  signal: AbortSignal
): Promise<Array<{ prepared: PreparedTripOpportunity; legs: RoutedTripLegInput[] }>> {
  const output = new Array<{ prepared: PreparedTripOpportunity; legs: RoutedTripLegInput[] }>(
    candidates.length
  );
  const controller = new AbortController();
  const sharedSignal = AbortSignal.any([signal, controller.signal]);
  let next = 0;
  let stopped = false;
  async function worker(): Promise<void> {
    while (!stopped && !sharedSignal.aborted && next < candidates.length) {
      const index = next;
      next += 1;
      try {
        output[index] = {
          prepared: candidates[index],
          legs: await mapboxDirections(candidates[index].points, fetcher, sharedSignal),
        };
      } catch (error) {
        stopped = true;
        controller.abort();
        throw error;
      }
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(MAPBOX_DIRECTIONS_CONCURRENCY, candidates.length) },
    () => worker()
  ));
  if (sharedSignal.aborted || output.some((result) => result == null)) {
    throw new TripRoutePlanError(
      "mapbox_failed",
      "Mapbox did not complete every shortlisted Haulspan load comparison."
    );
  }
  return output;
}

export async function calculateTripOpportunityEvaluation(
  prepared: PreparedTripOpportunityEvaluation,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<TripOpportunityResponse> {
  if (prepared.shortlisted.length === 0) return readyWithoutProvider(prepared);
  const signal = AbortSignal.any([
    AbortSignal.timeout(TRIP_OPPORTUNITY_DEADLINE_MS),
    ...(requestSignal ? [requestSignal] : []),
  ]);
  const baselineLegs = await mapboxDirections(
    prepared.source.routablePoints as NonNullable<TripOpportunitySource["routablePoints"]>,
    fetcher,
    signal
  );
  const candidates = await routeCandidates(prepared.shortlisted, fetcher, signal);
  const exact = finalizeTripOpportunities({
    baselineCapacity: prepared.source.route.capacity,
    baselineLegs,
    candidates,
    economics: {
      driverPayEnabled: prepared.source.route.driverPayEnabled,
      policy: prepared.source.route.policy,
      tripGrossCents: prepared.source.route.grossCents,
      tripLoadCount: prepared.source.route.compensationContext.loadCount,
      tripVehicleCount: prepared.source.route.compensationContext.vehicleCount,
      tripStopCount: prepared.source.route.compensationContext.stopCount,
    },
  });
  return {
    ...generatedEnvelope(prepared.source),
    status: "ready",
    provider: "mapbox",
    providerRequestCount: prepared.providerRequestCount,
    baseline: exact.baseline,
    pool: {
      consideredCount: prepared.source.loads.length,
      eligibleCount: prepared.preparation.eligibleCount,
      excludedCount: prepared.preparation.excluded.length,
      exactEvaluatedCount: exact.opportunities.length,
      exactCandidateLimit: TRIP_OPPORTUNITY_EXACT_LIMIT,
      truncated: prepared.source.poolTruncated,
    },
    opportunities: exact.opportunities,
    excluded: prepared.preparation.excluded,
  };
}
