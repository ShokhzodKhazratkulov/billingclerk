/** Pure eligibility, insertion, capacity, and exact-economics planning. */
import { MoneyError, type Cents } from "../money";
import { analyzeTripCapacity } from "./capacity";
import {
  calculateTripCompensation,
  TripCompensationError,
} from "./compensation";
import type {
  TripOpportunityBaseline,
  TripOpportunityCandidate,
  TripOpportunityCoverageReason,
  TripOpportunityExcluded,
  TripOpportunityExclusionCode,
  TripOpportunityFact,
  TripOpportunityLoadRef,
  TripOpportunityReason,
} from "./opportunity-contract";
import {
  METERS_PER_MILE,
  analyzeRoutedTrip,
  moneyPerMileCents,
  type RoutableTripRoutePoint,
  type RoutedTripLegInput,
} from "./route-plan";
import type {
  CapacityAnalysis,
  TripCompensationPolicyInput,
  TripMovementPlan,
} from "./types";

export interface TripOpportunityLoadSource extends TripOpportunityLoadRef {
  status: string;
  driverId: string | null;
  workflowState: string | null;
  settled: boolean;
  originAddress: string | null;
  destinationAddress: string | null;
  originLatitude: number | null;
  originLongitude: number | null;
  destinationLatitude: number | null;
  destinationLongitude: number | null;
  activeVehicleIds: string[];
  grossCents: Cents | null;
}

export interface TripOpportunityPlanningInput {
  tripId: string;
  tripStartDay: string;
  tripEndDay: string;
  points: RoutableTripRoutePoint[];
  capacity: CapacityAnalysis;
  movements: TripMovementPlan[];
  nominalCapacity: number;
  loads: TripOpportunityLoadSource[];
  maxRoutePoints: number;
}

export interface PreparedTripOpportunity {
  load: TripOpportunityLoadSource;
  points: RoutableTripRoutePoint[];
  capacity: CapacityAnalysis;
  pickupInsertIndex: number;
  deliveryInsertIndex: number;
  heuristicIncrementalMeters: number;
}

export interface TripOpportunityPreparation {
  eligibleCount: number;
  excluded: TripOpportunityExcluded[];
  prepared: PreparedTripOpportunity[];
}

interface ExactEconomicsInput {
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
  tripGrossCents: Cents | null;
  tripLoadCount: number;
  tripVehicleCount: number;
  tripStopCount: number;
}

interface ExactCandidateInput {
  prepared: PreparedTripOpportunity;
  legs: RoutedTripLegInput[];
}

function reason(
  code: TripOpportunityExclusionCode,
  message: string
): TripOpportunityReason<TripOpportunityExclusionCode> {
  return { code, message };
}

function covered<T>(value: T): TripOpportunityFact<T> {
  return { value, coverage: { state: "covered", reason: null } };
}

function unknown<T>(reason: TripOpportunityCoverageReason): TripOpportunityFact<T> {
  return { value: null, coverage: { state: "unknown", reason } };
}

function loadRef(load: TripOpportunityLoadSource): TripOpportunityLoadRef {
  return {
    loadId: load.loadId,
    loadNumber: load.loadNumber,
    customerName: load.customerName,
    origin: load.origin,
    destination: load.destination,
    pickupDate: load.pickupDate,
    promisedDeliveryDate: load.promisedDeliveryDate,
    vehicleCount: load.vehicleCount,
    billingHref: load.billingHref,
  };
}

function finiteCoordinate(value: number | null, min: number, max: number): boolean {
  return value != null && Number.isFinite(value) && value >= min && value <= max;
}

export function opportunityExclusions(
  load: TripOpportunityLoadSource,
  tripStartDay: string,
  tripEndDay: string
): Array<TripOpportunityReason<TripOpportunityExclusionCode>> {
  const reasons: Array<TripOpportunityReason<TripOpportunityExclusionCode>> = [];
  if (load.status !== "Pending") {
    reasons.push(reason(
      "load_status_not_available",
      "This load is no longer Pending and cannot be added as available freight."
    ));
  }
  if (load.driverId) {
    reasons.push(reason(
      "load_directly_dispatched",
      "This load is already owned by a direct-dispatch driver. Move it deliberately before Trip planning."
    ));
  }
  if (load.workflowState && load.workflowState !== "Assigned") {
    reasons.push(reason(
      "load_workflow_started",
      "The direct driver workflow has started, so this load cannot be silently moved into a Trip."
    ));
  }
  if (load.settled) {
    reasons.push(reason(
      "load_already_settled",
      "This load already has driver-pay settlement evidence."
    ));
  }
  if (!load.pickupDate) {
    reasons.push(reason("pickup_appointment_missing", "A committed pickup day is required."));
  }
  if (!load.promisedDeliveryDate) {
    reasons.push(reason("delivery_appointment_missing", "A promised delivery day is required."));
  }
  if (load.pickupDate && load.pickupDate < tripStartDay) {
    reasons.push(reason(
      "pickup_before_trip_window",
      "The committed pickup day is before this Trip's planned window."
    ));
  }
  if (load.pickupDate && load.pickupDate > tripEndDay) {
    reasons.push(reason(
      "pickup_after_trip_window",
      "The committed pickup day is after this Trip's planned window."
    ));
  }
  if (load.promisedDeliveryDate && load.promisedDeliveryDate > tripEndDay) {
    reasons.push(reason(
      "delivery_after_trip_window",
      "The promised delivery day is after this Trip's planned window."
    ));
  }
  if (
    load.pickupDate &&
    load.promisedDeliveryDate &&
    load.promisedDeliveryDate < load.pickupDate
  ) {
    reasons.push(reason(
      "appointment_order_invalid",
      "The promised delivery day is before the pickup day."
    ));
  }
  if (load.activeVehicleIds.length === 0) {
    reasons.push(reason(
      "vehicle_identity_missing",
      "Add the load's Vehicle records before using it in capacity planning."
    ));
  } else if (load.activeVehicleIds.length !== load.vehicleCount) {
    reasons.push(reason(
      "vehicle_manifest_mismatch",
      "The active Vehicle records do not match the load's declared vehicle count."
    ));
  }
  const coordinatesCovered =
    finiteCoordinate(load.originLatitude, -90, 90) &&
    finiteCoordinate(load.originLongitude, -180, 180) &&
    finiteCoordinate(load.destinationLatitude, -90, 90) &&
    finiteCoordinate(load.destinationLongitude, -180, 180);
  if (!coordinatesCovered) {
    reasons.push(reason(
      "coordinates_missing",
      "Both load endpoints need verified coordinates before road-route comparison."
    ));
  }
  return reasons;
}

function haversineMeters(
  left: RoutableTripRoutePoint,
  right: RoutableTripRoutePoint
): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const lat1 = radians(left.latitude);
  const lat2 = radians(right.latitude);
  const deltaLat = lat2 - lat1;
  const deltaLng = radians(right.longitude - left.longitude);
  const sinLat = Math.sin(deltaLat / 2);
  const sinLng = Math.sin(deltaLng / 2);
  const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return Math.round(6_371_008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function insertionDeltaMeters(
  points: readonly RoutableTripRoutePoint[],
  index: number,
  inserted: RoutableTripRoutePoint
): number {
  const before = points[index - 1];
  const after = points[index];
  return (before ? haversineMeters(before, inserted) : 0) +
    (after ? haversineMeters(inserted, after) : 0) -
    (before && after ? haversineMeters(before, after) : 0);
}

function candidatePoint(
  load: TripOpportunityLoadSource,
  purpose: "Pickup" | "Delivery"
): RoutableTripRoutePoint {
  const pickup = purpose === "Pickup";
  return {
    id: `opportunity:${load.loadId}:${purpose.toLowerCase()}`,
    kind: "stop",
    sequence: 0,
    label: pickup ? load.origin : load.destination,
    address: pickup ? load.originAddress : load.destinationAddress,
    purpose,
    latitude: (pickup ? load.originLatitude : load.destinationLatitude) as number,
    longitude: (pickup ? load.originLongitude : load.destinationLongitude) as number,
    loadIds: [load.loadId],
  };
}

function candidateMovements(
  load: TripOpportunityLoadSource,
  pickupStopId: string,
  deliveryStopId: string
): TripMovementPlan[] {
  return load.activeVehicleIds.map((vehicleId, index) => ({
    id: `opportunity:${load.loadId}:movement:${index + 1}`,
    vehicleId,
    pickupStopId,
    deliveryStopId,
    capacityUnits: 1,
    removedAt: null,
  }));
}

function capacityForInsertion(
  points: RoutableTripRoutePoint[],
  movements: TripMovementPlan[],
  nominalCapacity: number
): CapacityAnalysis {
  const stops = points
    .filter(({ kind }) => kind === "stop")
    .map((point, index) => ({ id: point.id, sequence: index + 1 }));
  return analyzeTripCapacity(stops, movements, nominalCapacity);
}

function bestInsertion(
  input: TripOpportunityPlanningInput,
  load: TripOpportunityLoadSource
): PreparedTripOpportunity | null {
  const pickup = candidatePoint(load, "Pickup");
  const delivery = candidatePoint(load, "Delivery");
  const firstInsert = input.points[0]?.kind === "start-anchor" ? 1 : 0;
  const beforeEnd = input.points.at(-1)?.kind === "end-anchor"
    ? input.points.length - 1
    : input.points.length;
  const options: Array<{
    pickupIndex: number;
    deliveryIndex: number;
    addedMeters: number;
  }> = [];

  for (let pickupIndex = firstInsert; pickupIndex <= beforeEnd; pickupIndex += 1) {
    const withPickup = input.points.slice();
    withPickup.splice(pickupIndex, 0, pickup);
    const pickupDelta = insertionDeltaMeters(input.points, pickupIndex, pickup);
    for (
      let deliveryIndex = pickupIndex + 1;
      deliveryIndex <= beforeEnd + 1;
      deliveryIndex += 1
    ) {
      options.push({
        pickupIndex,
        deliveryIndex,
        addedMeters: pickupDelta + insertionDeltaMeters(withPickup, deliveryIndex, delivery),
      });
    }
  }
  options.sort((left, right) =>
    left.addedMeters - right.addedMeters ||
    left.pickupIndex - right.pickupIndex ||
    left.deliveryIndex - right.deliveryIndex
  );
  for (const option of options) {
    const points = input.points.slice();
    points.splice(option.pickupIndex, 0, pickup);
    points.splice(option.deliveryIndex, 0, delivery);
    const capacity = capacityForInsertion(
      points,
      [
        ...input.movements,
        ...candidateMovements(load, pickup.id, delivery.id),
      ],
      input.nominalCapacity
    );
    if (capacity.capacityStatus === "within") {
      return {
        load,
        points: points.map((point, index) => ({ ...point, sequence: index + 1 })),
        capacity,
        pickupInsertIndex: option.pickupIndex,
        deliveryInsertIndex: option.deliveryIndex,
        heuristicIncrementalMeters: option.addedMeters,
      };
    }
  }
  return null;
}

export function prepareTripOpportunities(
  input: TripOpportunityPlanningInput
): TripOpportunityPreparation {
  const excluded: TripOpportunityExcluded[] = [];
  const prepared: PreparedTripOpportunity[] = [];
  let eligibleCount = 0;
  for (const load of input.loads) {
    const reasons = opportunityExclusions(load, input.tripStartDay, input.tripEndDay);
    if (input.points.length + 2 > input.maxRoutePoints) {
      reasons.push(reason(
        "route_point_limit",
        `Adding this load would exceed the ${input.maxRoutePoints}-point routing limit.`
      ));
    }
    if (reasons.length > 0) {
      excluded.push({ ...loadRef(load), reasons });
      continue;
    }
    const insertion = bestInsertion(input, load);
    if (!insertion) {
      excluded.push({
        ...loadRef(load),
        reasons: [reason(
          "capacity_exceeded",
          "No pickup-before-delivery insertion fits this Trip's confirmed trailer capacity."
        )],
      });
      continue;
    }
    eligibleCount += 1;
    prepared.push(insertion);
  }
  prepared.sort((left, right) =>
    left.heuristicIncrementalMeters - right.heuristicIncrementalMeters ||
    left.load.loadId.localeCompare(right.load.loadId)
  );
  return { eligibleCount, excluded, prepared };
}

function safeDelta(left: number, right: number, label: string): number {
  const value = left - right;
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} exceeds safe precision`);
  return value;
}

function contributionProjection(
  economics: ExactEconomicsInput,
  grossCents: Cents | null,
  mileage: number,
  loadCount: number,
  vehicleCount: number,
  stopCount: number
): TripOpportunityFact<Cents> {
  if (grossCents == null) return unknown("trip_gross_incomplete");
  if (!economics.driverPayEnabled) return unknown("driver_pay_disabled");
  if (!economics.policy) return unknown("compensation_policy_missing");
  try {
    return covered(calculateTripCompensation(economics.policy, {
      grossBasisCents: grossCents,
      loadCount,
      vehicleCount,
      mileageBasisMiles: mileage,
      stopCount,
    }).contributionCents);
  } catch (error) {
    if (error instanceof TripCompensationError) return unknown("compensation_policy_invalid");
    throw error;
  }
}

function candidateGrossFact(grossCents: Cents | null): TripOpportunityFact<Cents> {
  return grossCents == null ? unknown("confirmed_gross_missing") : covered(grossCents);
}

function exactCandidate(
  baseline: ReturnType<typeof analyzeRoutedTrip>,
  baselineContribution: TripOpportunityFact<Cents>,
  input: ExactCandidateInput,
  economics: ExactEconomicsInput
): TripOpportunityCandidate {
  const routed = analyzeRoutedTrip(input.legs, input.prepared.capacity);
  const incrementalDistanceMeters = safeDelta(
    routed.metrics.totalDistanceMeters,
    baseline.metrics.totalDistanceMeters,
    "Incremental distance"
  );
  const incrementalDurationSeconds = safeDelta(
    routed.metrics.totalDurationSeconds,
    baseline.metrics.totalDurationSeconds,
    "Incremental duration"
  );
  const incrementalMiles = Math.round(incrementalDistanceMeters / METERS_PER_MILE);
  const grossFact = candidateGrossFact(input.prepared.load.grossCents);
  let candidateTripGross: Cents | null = null;
  if (economics.tripGrossCents != null && input.prepared.load.grossCents != null) {
    candidateTripGross = economics.tripGrossCents + input.prepared.load.grossCents;
    if (!Number.isSafeInteger(candidateTripGross) || candidateTripGross < 0) {
      throw new MoneyError("Trip opportunity gross exceeds safe integer cents");
    }
  }
  const candidateContribution = contributionProjection(
    economics,
    candidateTripGross,
    routed.metrics.totalMiles,
    economics.tripLoadCount + 1,
    economics.tripVehicleCount + input.prepared.load.activeVehicleIds.length,
    economics.tripStopCount + 2
  );
  const incrementalContribution =
    baselineContribution.value == null || candidateContribution.value == null
      ? unknown<Cents>(
          input.prepared.load.grossCents == null
            ? "confirmed_gross_missing"
            : candidateContribution.coverage.state === "unknown"
              ? candidateContribution.coverage.reason
              : baselineContribution.coverage.state === "unknown"
                ? baselineContribution.coverage.reason
                : "compensation_policy_invalid"
        )
      : covered(safeDelta(
          candidateContribution.value,
          baselineContribution.value,
          "Incremental contribution"
        ));
  const positiveDistance = incrementalDistanceMeters > 0;
  const grossPerMile = !positiveDistance
    ? unknown<Cents>("incremental_distance_not_positive")
    : grossFact.value == null
      ? unknown<Cents>("confirmed_gross_missing")
      : covered(moneyPerMileCents(grossFact.value, incrementalDistanceMeters) as Cents);
  const contributionPerMile = !positiveDistance
    ? unknown<Cents>("incremental_distance_not_positive")
    : incrementalContribution.value == null
      ? unknown<Cents>(incrementalContribution.coverage.state === "unknown"
          ? incrementalContribution.coverage.reason
          : "compensation_policy_invalid")
      : covered(moneyPerMileCents(
          incrementalContribution.value,
          incrementalDistanceMeters,
          true
        ) as Cents);
  const deadheadReduction =
    baseline.metrics.deadheadDistanceMeters == null || routed.metrics.deadheadDistanceMeters == null
      ? unknown<number>("deadhead_unavailable")
      : covered(safeDelta(
          baseline.metrics.deadheadDistanceMeters,
          routed.metrics.deadheadDistanceMeters,
          "Deadhead reduction"
        ));
  const emptySlotReduction =
    baseline.metrics.emptySlotMeterUnits == null || routed.metrics.emptySlotMeterUnits == null
      ? unknown<number>("capacity_utilization_unavailable")
      : covered(safeDelta(
          baseline.metrics.emptySlotMeterUnits,
          routed.metrics.emptySlotMeterUnits,
          "Empty-slot reduction"
        ));
  const reasons: TripOpportunityCandidate["reasons"] = [
    {
      code: "route_fit",
      message: `Mapbox recomputed this insertion at ${incrementalMiles} incremental miles.`,
    },
    {
      code: "capacity_fit",
      message: "Every leg remains within the Trip's confirmed trailer capacity.",
    },
  ];
  if (grossFact.value != null && incrementalContribution.value != null) {
    reasons.push({
      code: "economics_covered",
      message: "Gross and incremental contribution use confirmed Haulspan money facts.",
    });
  }
  return {
    ...loadRef(input.prepared.load),
    rank: 0,
    pickupInsertIndex: input.prepared.pickupInsertIndex,
    deliveryInsertIndex: input.prepared.deliveryInsertIndex,
    metrics: {
      incrementalDistanceMeters,
      incrementalMiles,
      incrementalDurationSeconds,
      deadheadReductionMeters: deadheadReduction,
      emptySlotMeterUnitsReduction: emptySlotReduction,
      confirmedGrossCents: grossFact,
      incrementalContributionCents: incrementalContribution,
      grossPerIncrementalMileCents: grossPerMile,
      contributionPerIncrementalMileCents: contributionPerMile,
    },
    reasons,
  };
}

function compareCandidates(
  left: TripOpportunityCandidate,
  right: TripOpportunityCandidate
): number {
  const byKnownContribution = Number(right.metrics.incrementalContributionCents.value != null) -
    Number(left.metrics.incrementalContributionCents.value != null);
  if (byKnownContribution !== 0) return byKnownContribution;
  const contribution = (right.metrics.incrementalContributionCents.value ?? Number.NEGATIVE_INFINITY) -
    (left.metrics.incrementalContributionCents.value ?? Number.NEGATIVE_INFINITY);
  if (contribution !== 0) return contribution;
  const grossPerMile = (right.metrics.grossPerIncrementalMileCents.value ?? Number.NEGATIVE_INFINITY) -
    (left.metrics.grossPerIncrementalMileCents.value ?? Number.NEGATIVE_INFINITY);
  if (grossPerMile !== 0) return grossPerMile;
  const emptySlots = (right.metrics.emptySlotMeterUnitsReduction.value ?? Number.NEGATIVE_INFINITY) -
    (left.metrics.emptySlotMeterUnitsReduction.value ?? Number.NEGATIVE_INFINITY);
  if (emptySlots !== 0) return emptySlots;
  return left.metrics.incrementalDistanceMeters - right.metrics.incrementalDistanceMeters ||
    left.loadId.localeCompare(right.loadId);
}

export function finalizeTripOpportunities(input: {
  baselineCapacity: CapacityAnalysis;
  baselineLegs: RoutedTripLegInput[];
  candidates: ExactCandidateInput[];
  economics: ExactEconomicsInput;
}): { baseline: TripOpportunityBaseline; opportunities: TripOpportunityCandidate[] } {
  const baseline = analyzeRoutedTrip(input.baselineLegs, input.baselineCapacity);
  const baselineContribution = contributionProjection(
    input.economics,
    input.economics.tripGrossCents,
    baseline.metrics.totalMiles,
    input.economics.tripLoadCount,
    input.economics.tripVehicleCount,
    input.economics.tripStopCount
  );
  const opportunities = input.candidates
    .map((candidate) => exactCandidate(
      baseline,
      baselineContribution,
      candidate,
      input.economics
    ))
    .sort(compareCandidates)
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }));
  return {
    baseline: {
      totalDistanceMeters: baseline.metrics.totalDistanceMeters,
      totalMiles: baseline.metrics.totalMiles,
      totalDurationSeconds: baseline.metrics.totalDurationSeconds,
      deadheadDistanceMeters: baseline.metrics.deadheadDistanceMeters == null
        ? unknown("deadhead_unavailable")
        : covered(baseline.metrics.deadheadDistanceMeters),
      emptySlotMeterUnits: baseline.metrics.emptySlotMeterUnits == null
        ? unknown("capacity_utilization_unavailable")
        : covered(baseline.metrics.emptySlotMeterUnits),
    },
    opportunities,
  };
}
