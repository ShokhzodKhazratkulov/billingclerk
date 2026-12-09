/**
 * Pure Trip scenario planning and money projection.
 *
 * ZERO-SERVER-IMPORT MODULE. It combines canonical booked-load facts with
 * request-scoped candidates, then reuses the same stop and capacity engines as
 * durable Trips. Nothing here can persist a candidate or authorize a write.
 */
import { MoneyError, type Cents } from "@/lib/money";
import { analyzeTripCapacity } from "./capacity";
import {
  calculateTripCompensation,
  TripCompensationError,
} from "./compensation";
import {
  planDriverDayTrip,
  type DriverDayPlanLoad,
} from "./builder-plan";
import type {
  TripScenarioCandidateInput,
  TripScenarioEconomics,
  TripScenarioPreview,
  TripScenarioPreviewMovement,
  TripScenarioPreviewStop,
  TripScenarioSourceRef,
} from "./scenario-contract";
import type { TripCompensationPolicyInput } from "./types";

const CANDIDATE_PREFIX = "candidate:";

export interface TripScenarioBookedPlanSource {
  id: string;
  loadNumber: string | null;
  origin: string;
  originAddress: string | null;
  originType: string | null;
  originLat: number | null;
  originLng: number | null;
  destination: string;
  destinationAddress: string | null;
  destinationType: string | null;
  destLat: number | null;
  destLng: number | null;
  vehicleIds: string[];
  grossCents: Cents | null;
}

export interface BuildTripScenarioPlanInput {
  bookedLoads: readonly TripScenarioBookedPlanSource[];
  candidates: readonly TripScenarioCandidateInput[];
  nominalVehicleCapacity: number | null;
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
}

export interface BuiltTripScenarioPlan {
  plan: TripScenarioPreview["plan"];
  economics: TripScenarioEconomics;
}

export class TripScenarioPlanError extends MoneyError {
  constructor(
    readonly code: "unsafe_money" | "invalid_plan",
    message: string
  ) {
    super(message);
    this.name = "TripScenarioPlanError";
  }
}

function candidatePlanId(candidateId: string): string {
  return `${CANDIDATE_PREFIX}${candidateId}`;
}

function sourceKey(source: TripScenarioSourceRef): string {
  return source.kind === "booked"
    ? `booked:${source.loadId}`
    : `candidate:${source.candidateId}`;
}

function sourceRef(planLoadId: string): TripScenarioSourceRef {
  if (planLoadId.startsWith(CANDIDATE_PREFIX)) {
    return { kind: "candidate", candidateId: planLoadId.slice(CANDIDATE_PREFIX.length) };
  }
  return { kind: "booked", loadId: planLoadId };
}

function scenarioPlanLoads(
  bookedLoads: readonly TripScenarioBookedPlanSource[],
  candidates: readonly TripScenarioCandidateInput[]
): DriverDayPlanLoad[] {
  const booked = bookedLoads.map((load, index): DriverDayPlanLoad => ({
    id: load.id,
    loadNumber: load.loadNumber,
    boardPosition: index,
    origin: load.origin,
    originAddress: load.originAddress,
    originType: load.originType,
    originLat: load.originLat,
    originLng: load.originLng,
    destination: load.destination,
    destinationAddress: load.destinationAddress,
    destinationType: load.destinationType,
    destLat: load.destLat,
    destLng: load.destLng,
    vehicles: load.vehicleIds.map((id) => ({ id })),
  }));
  const offset = booked.length;
  const speculative = candidates.map((candidate, index): DriverDayPlanLoad => ({
    id: candidatePlanId(candidate.candidateId),
    loadNumber: candidate.label,
    boardPosition: offset + index,
    origin: candidate.pickup.name,
    originAddress: candidate.pickup.address,
    originType: candidate.pickup.locationType,
    originLat: candidate.pickup.latitude,
    originLng: candidate.pickup.longitude,
    destination: candidate.delivery.name,
    destinationAddress: candidate.delivery.address,
    destinationType: candidate.delivery.locationType,
    destLat: candidate.delivery.latitude,
    destLng: candidate.delivery.longitude,
    vehicles: Array.from({ length: candidate.vehicleCount }, (_, vehicleIndex) => ({
      id: `${candidatePlanId(candidate.candidateId)}:vehicle:${vehicleIndex + 1}`,
    })),
  }));
  return [...booked, ...speculative];
}

function completeSubtotal(values: readonly (Cents | null)[], label: string): Cents | null {
  if (values.some((value) => value == null)) return null;
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value) || (value as Cents) < 0) {
      throw new TripScenarioPlanError("unsafe_money", `${label} contains invalid cents`);
    }
    total += value as Cents;
    if (!Number.isSafeInteger(total)) {
      throw new TripScenarioPlanError("unsafe_money", `${label} exceeds safe integer cents`);
    }
  }
  return total;
}

function combinedGross(
  bookedGrossCents: Cents | null,
  speculativeGrossCents: Cents | null
): Cents | null {
  if (bookedGrossCents == null || speculativeGrossCents == null) return null;
  const total = bookedGrossCents + speculativeGrossCents;
  if (!Number.isSafeInteger(total)) {
    throw new TripScenarioPlanError("unsafe_money", "Scenario gross exceeds safe integer cents");
  }
  return total;
}

function payProjection(input: {
  grossCents: Cents | null;
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
  loadCount: number;
  vehicleCount: number;
  stopCount: number;
}): Pick<
  TripScenarioEconomics,
  "projectedDriverPayCents" | "projectedContributionCents" | "payBasis" | "payStatus"
> {
  if (input.grossCents == null) {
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
    const projection = calculateTripCompensation(input.policy, {
      grossBasisCents: input.grossCents,
      loadCount: input.loadCount,
      vehicleCount: input.vehicleCount,
      mileageBasisMiles: null,
      stopCount: input.stopCount,
    });
    return {
      projectedDriverPayCents: projection.driverPayCents,
      projectedContributionCents: projection.contributionCents,
      payBasis: projection.basis,
      payStatus: "ready",
    };
  } catch (error) {
    if (!(error instanceof TripCompensationError)) throw error;
    return {
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      payBasis: input.policy.basis,
      payStatus:
        error.code === "mileage_missing"
          ? "route_miles_required"
          : error.code === "manual_pay_missing"
            ? "manual_pay_required"
            : error.code === "policy_not_found"
              ? "policy_missing"
              : "policy_invalid",
    };
  }
}

export function buildTripScenarioPlan(
  input: BuildTripScenarioPlanInput
): BuiltTripScenarioPlan {
  if (input.bookedLoads.length + input.candidates.length === 0) {
    throw new TripScenarioPlanError("invalid_plan", "A Trip scenario must contain a source");
  }
  const planned = planDriverDayTrip(scenarioPlanLoads(input.bookedLoads, input.candidates));
  const movements: TripScenarioPreviewMovement[] = planned.movements.map((movement) => ({
    source: sourceRef(movement.loadId),
    vehicleKey: movement.vehicleId,
    pickupStopKey: movement.pickupStopKey,
    deliveryStopKey: movement.deliveryStopKey,
    capacityUnits: 1,
  }));
  const capacity = analyzeTripCapacity(
    planned.stops.map((stop) => ({ id: stop.key, sequence: stop.sequence })),
    movements.map((movement, index) => ({
      id: `scenario-movement:${index + 1}`,
      vehicleId: movement.vehicleKey,
      pickupStopId: movement.pickupStopKey,
      deliveryStopId: movement.deliveryStopKey,
      capacityUnits: movement.capacityUnits,
      removedAt: null,
    })),
    input.nominalVehicleCapacity
  );
  if (capacity.capacityStatus === "invalid") {
    throw new TripScenarioPlanError(
      "invalid_plan",
      capacity.issues[0]?.message ?? "The scenario movement plan is invalid"
    );
  }

  const capacityByStop = new Map(capacity.timeline.map((point) => [point.stopId, point]));
  const sourcesByStop = new Map<string, Map<string, TripScenarioSourceRef>>();
  const pickupUnits = new Map<string, number>();
  const deliveryUnits = new Map<string, number>();
  for (const movement of movements) {
    for (const stopKey of [movement.pickupStopKey, movement.deliveryStopKey]) {
      const refs = sourcesByStop.get(stopKey) ?? new Map<string, TripScenarioSourceRef>();
      refs.set(sourceKey(movement.source), movement.source);
      sourcesByStop.set(stopKey, refs);
    }
    pickupUnits.set(
      movement.pickupStopKey,
      (pickupUnits.get(movement.pickupStopKey) ?? 0) + movement.capacityUnits
    );
    deliveryUnits.set(
      movement.deliveryStopKey,
      (deliveryUnits.get(movement.deliveryStopKey) ?? 0) + movement.capacityUnits
    );
  }
  const stops: TripScenarioPreviewStop[] = planned.stops.map((stop) => ({
    key: stop.key,
    sequence: stop.sequence,
    purpose: stop.purpose,
    name: stop.name,
    address: stop.address,
    city: stop.city,
    state: stop.state,
    latitude: stop.latitude,
    longitude: stop.longitude,
    sourceRefs: [...(sourcesByStop.get(stop.key)?.values() ?? [])].sort((left, right) =>
      sourceKey(left).localeCompare(sourceKey(right))
    ),
    pickupUnits: pickupUnits.get(stop.key) ?? 0,
    deliveryUnits: deliveryUnits.get(stop.key) ?? 0,
    onboardAfter: capacityByStop.get(stop.key)?.onboardAfter ?? 0,
  }));

  const bookedValues = input.bookedLoads.map(({ grossCents }) => grossCents);
  const speculativeValues = input.candidates.map(({ provisionalGrossCents }) =>
    provisionalGrossCents as Cents | null
  );
  const bookedGrossCents = completeSubtotal(bookedValues, "Booked scenario gross");
  const speculativeGrossCents = completeSubtotal(
    speculativeValues,
    "Speculative scenario gross"
  );
  const grossCents = combinedGross(bookedGrossCents, speculativeGrossCents);
  const pay = payProjection({
    grossCents,
    driverPayEnabled: input.driverPayEnabled,
    policy: input.policy,
    loadCount: input.bookedLoads.length + input.candidates.length,
    vehicleCount: movements.length,
    stopCount: stops.length,
  });

  return {
    plan: {
      bookedLoadCount: input.bookedLoads.length,
      candidateCount: input.candidates.length,
      vehicleCount: movements.length,
      stops,
      movements,
      capacity,
    },
    economics: {
      bookedGrossCents,
      speculativeGrossCents,
      grossCents,
      bookedGrossCoverage: {
        known: bookedValues.filter((value) => value != null).length,
        total: bookedValues.length,
      },
      speculativeGrossCoverage: {
        known: speculativeValues.filter((value) => value != null).length,
        total: speculativeValues.length,
      },
      includesProvisionalMoney: input.candidates.length > 0,
      ...pay,
    },
  };
}
