/**
 * Client-safe Trip routing contract and pure route/economics arithmetic.
 *
 * ZERO-SERVER-IMPORT MODULE. Mapbox IO and tenant reads live in
 * `route-plan-server.ts`; React may import every type and formatter here
 * without pulling database or Node modules across the C-8 bundle boundary.
 */
import {
  MoneyError,
  roundCents,
  roundSignedCents,
  type Cents,
} from "../money";
import type { CapacityAnalysis } from "./types";
import type { CompensationBasis } from "./vocabulary";

export const METERS_PER_MILE = 1_609.344;

export type TripRoutePointKind = "start-anchor" | "stop" | "end-anchor";
export type TripRouteLegKind = "anchor-out" | "inter-stop" | "anchor-home";
export type TripRouteLoadState = "empty" | "loaded" | "unknown";

export interface TripRoutePoint {
  id: string;
  kind: TripRoutePointKind;
  sequence: number;
  label: string;
  address: string | null;
  purpose: string | null;
  latitude: number | null;
  longitude: number | null;
  loadIds: string[];
}

export interface RoutableTripRoutePoint extends TripRoutePoint {
  latitude: number;
  longitude: number;
}

export interface TripRouteMissingPoint {
  id: string;
  label: string;
  kind: TripRoutePointKind;
  loadIds: string[];
  reason: "coordinates_missing";
}

export interface RoutedTripLegInput {
  from: RoutableTripRoutePoint;
  to: RoutableTripRoutePoint;
  distanceMeters: number;
  durationSeconds: number;
  geometry: Array<[number, number]>;
}

export interface TripRouteLeg extends RoutedTripLegInput {
  index: number;
  kind: TripRouteLegKind;
  onboardUnits: number | null;
  loadState: TripRouteLoadState;
}

export interface TripRouteMetrics {
  totalDistanceMeters: number;
  totalMiles: number;
  totalDurationSeconds: number;
  deadheadDistanceMeters: number | null;
  loadedDistanceMeters: number | null;
  emptySlotMeterUnits: number | null;
  capacityUtilizationBps: number | null;
  nominalCapacity: number | null;
}

export interface TripRouteEconomicsProjection {
  grossCents: Cents | null;
  projectedDriverPayCents: Cents | null;
  projectedContributionCents: Cents | null;
  grossPerMileCents: Cents | null;
  contributionPerMileCents: Cents | null;
  payBasis: CompensationBasis | null;
  unavailableReason: string | null;
}

export interface TripRouteReady {
  status: "ready";
  tripId: string;
  tripVersion: number;
  sourceFingerprint: string;
  provider: "mapbox";
  profile: "mapbox/driving";
  generatedAt: string;
  points: RoutableTripRoutePoint[];
  missingPoints: [];
  legs: TripRouteLeg[];
  metrics: TripRouteMetrics;
  economics: TripRouteEconomicsProjection;
  map: {
    publicToken: string | null;
    styleUrl: "mapbox://styles/mapbox/streets-v12";
  };
}

export interface TripRouteIncomplete {
  status: "incomplete";
  tripId: string;
  tripVersion: number;
  sourceFingerprint: string;
  points: TripRoutePoint[];
  missingPoints: TripRouteMissingPoint[];
  reason: "coordinates_missing" | "not_enough_points";
  map: {
    publicToken: string | null;
    styleUrl: "mapbox://styles/mapbox/streets-v12";
  };
}

export type TripRoutePlan = TripRouteReady | TripRouteIncomplete;

export interface TripRouteOptimizationPreview {
  status: "ready";
  tripId: string;
  tripVersion: number;
  sourceFingerprint: string;
  changed: boolean;
  currentStopIds: string[];
  suggestedStopIds: string[];
  durationSecondsBefore: number;
  durationSecondsAfter: number;
  fixedEndpointIds: [string, string];
  strategy: "precedence_constrained_duration";
  suggested: TripRouteReady;
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer, got ${value}`);
  }
  return value;
}

export function wholeMilesFromMeters(meters: number): number {
  nonNegativeInteger(meters, "route meters");
  return Math.round(meters / METERS_PER_MILE);
}

export function moneyPerMileCents(
  amountCents: Cents | null,
  distanceMeters: number,
  signed = false
): Cents | null {
  nonNegativeInteger(distanceMeters, "route meters");
  if (amountCents == null || distanceMeters === 0) return null;
  if (!Number.isSafeInteger(amountCents)) {
    throw new MoneyError(`route economics: amount must be integer cents, got ${amountCents}`);
  }
  const exactMiles = distanceMeters / METERS_PER_MILE;
  return signed
    ? roundSignedCents(amountCents / exactMiles)
    : roundCents(amountCents / exactMiles);
}

function routeLegKind(
  from: RoutableTripRoutePoint,
  to: RoutableTripRoutePoint
): TripRouteLegKind {
  if (from.kind === "start-anchor") return "anchor-out";
  if (to.kind === "end-anchor") return "anchor-home";
  return "inter-stop";
}

function onboardAfter(
  point: RoutableTripRoutePoint,
  capacity: CapacityAnalysis,
  timeline: ReadonlyMap<string, number>
): number | null {
  if (capacity.capacityStatus === "invalid") return null;
  if (point.kind === "start-anchor") return 0;
  if (point.kind === "end-anchor") return capacity.finalOnboard;
  return timeline.get(point.id) ?? null;
}

/**
 * Join Mapbox road legs to Haulspan's vehicle timeline. Mapbox knows geography;
 * only Haulspan knows whether the trailer is empty on a particular leg.
 */
export function analyzeRoutedTrip(
  inputs: readonly RoutedTripLegInput[],
  capacity: CapacityAnalysis
): { legs: TripRouteLeg[]; metrics: TripRouteMetrics } {
  const timeline = new Map(
    capacity.timeline.map((point) => [point.stopId, point.onboardAfter] as const)
  );
  let totalDistanceMeters = 0;
  let totalDurationSeconds = 0;
  let deadheadDistanceMeters = 0;
  let loadedDistanceMeters = 0;
  let emptySlotMeterUnits = 0;
  let occupiedMeterUnits = 0;
  let capacityMeterUnits = 0;
  let loadStateCovered = true;
  let utilizationCovered = capacity.nominalCapacity != null;

  const legs = inputs.map((input, index): TripRouteLeg => {
    const distanceMeters = nonNegativeInteger(input.distanceMeters, `leg ${index + 1} meters`);
    const durationSeconds = nonNegativeInteger(input.durationSeconds, `leg ${index + 1} seconds`);
    totalDistanceMeters += distanceMeters;
    totalDurationSeconds += durationSeconds;
    if (!Number.isSafeInteger(totalDistanceMeters) || !Number.isSafeInteger(totalDurationSeconds)) {
      throw new RangeError("Trip route totals exceed safe integer precision");
    }

    const onboardUnits = onboardAfter(input.from, capacity, timeline);
    const loadState: TripRouteLoadState = onboardUnits == null
      ? "unknown"
      : onboardUnits === 0
        ? "empty"
        : "loaded";
    if (loadState === "unknown") {
      loadStateCovered = false;
      utilizationCovered = false;
    } else if (loadState === "empty") {
      deadheadDistanceMeters += distanceMeters;
    } else {
      loadedDistanceMeters += distanceMeters;
    }

    const nominalCapacity = capacity.nominalCapacity;
    if (
      utilizationCovered &&
      nominalCapacity != null &&
      onboardUnits != null &&
      onboardUnits >= 0 &&
      onboardUnits <= nominalCapacity
    ) {
      const openUnits = nominalCapacity - onboardUnits;
      emptySlotMeterUnits += openUnits * distanceMeters;
      occupiedMeterUnits += onboardUnits * distanceMeters;
      capacityMeterUnits += nominalCapacity * distanceMeters;
      if (
        !Number.isSafeInteger(emptySlotMeterUnits) ||
        !Number.isSafeInteger(occupiedMeterUnits) ||
        !Number.isSafeInteger(capacityMeterUnits)
      ) {
        throw new RangeError("Trip capacity-mile totals exceed safe integer precision");
      }
    } else if (nominalCapacity != null) {
      utilizationCovered = false;
    }

    return {
      ...input,
      distanceMeters,
      durationSeconds,
      index,
      kind: routeLegKind(input.from, input.to),
      onboardUnits,
      loadState,
    };
  });

  return {
    legs,
    metrics: {
      totalDistanceMeters,
      totalMiles: wholeMilesFromMeters(totalDistanceMeters),
      totalDurationSeconds,
      deadheadDistanceMeters: loadStateCovered ? deadheadDistanceMeters : null,
      loadedDistanceMeters: loadStateCovered ? loadedDistanceMeters : null,
      emptySlotMeterUnits: utilizationCovered ? emptySlotMeterUnits : null,
      capacityUtilizationBps:
        utilizationCovered && capacityMeterUnits > 0
          ? Math.round((occupiedMeterUnits * 10_000) / capacityMeterUnits)
          : null,
      nominalCapacity: capacity.nominalCapacity,
    },
  };
}

export function routeEconomicsProjection(input: {
  grossCents: Cents | null;
  projectedDriverPayCents: Cents | null;
  projectedContributionCents: Cents | null;
  payBasis: CompensationBasis | null;
  unavailableReason: string | null;
  totalDistanceMeters: number;
}): TripRouteEconomicsProjection {
  return {
    grossCents: input.grossCents,
    projectedDriverPayCents: input.projectedDriverPayCents,
    projectedContributionCents: input.projectedContributionCents,
    grossPerMileCents: moneyPerMileCents(
      input.grossCents,
      input.totalDistanceMeters
    ),
    contributionPerMileCents: moneyPerMileCents(
      input.projectedContributionCents,
      input.totalDistanceMeters,
      true
    ),
    payBasis: input.payBasis,
    unavailableReason: input.unavailableReason,
  };
}
