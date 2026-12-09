import type { CompensationBasis } from "./vocabulary";
import type {
  TripAssignmentRecommendation,
  TripAssignmentRecommendationReason,
} from "./assignment-recommendation-contract";

export interface TripAssignmentCandidateFacts {
  driverId: string;
  driverName: string;
  availabilityStatus: string;
  truck: { id: string; label: string; status: string } | null;
  trailer: {
    id: string;
    label: string;
    status: string;
    nominalVehicleCapacity: number | null;
  } | null;
  driverOverlap: boolean;
  truckOverlap: boolean;
  trailerOverlap: boolean;
  payBasis: CompensationBasis | null;
}

function reason(
  code: TripAssignmentRecommendationReason["code"],
  severity: TripAssignmentRecommendationReason["severity"],
  message: string
): TripAssignmentRecommendationReason {
  return { code, severity, message };
}

export function planTripAssignmentRecommendations(input: {
  requiredPeakCapacity: number;
  driverPayEnabled: boolean;
  plannedMiles: number | null;
  candidates: readonly TripAssignmentCandidateFacts[];
}): TripAssignmentRecommendation[] {
  const rows = input.candidates.map((candidate): TripAssignmentRecommendation => {
    const reasons: TripAssignmentRecommendationReason[] = [];
    if (candidate.availabilityStatus === "OffDuty") {
      reasons.push(reason("off_duty", "blocker", "Driver is marked off duty."));
    }
    if (candidate.driverOverlap) reasons.push(reason("driver_overlap", "blocker", "Driver has an overlapping active Trip."));
    if (!candidate.truck) reasons.push(reason("truck_missing", "blocker", "No active truck is assigned to this driver."));
    else {
      if (candidate.truck.status !== "Active") reasons.push(reason("truck_out_of_service", "blocker", "Assigned truck is not active."));
      if (candidate.truckOverlap) reasons.push(reason("truck_overlap", "blocker", "Assigned truck has an overlapping active Trip."));
    }
    if (!candidate.trailer) reasons.push(reason("trailer_missing", "blocker", "No active trailer is assigned to this driver."));
    else {
      if (candidate.trailer.status !== "Active") reasons.push(reason("trailer_out_of_service", "blocker", "Assigned trailer is not active."));
      if (candidate.trailerOverlap) reasons.push(reason("trailer_overlap", "blocker", "Assigned trailer has an overlapping active Trip."));
      if (candidate.trailer.nominalVehicleCapacity == null) {
        reasons.push(reason("capacity_missing", "unknown", "Trailer capacity is not recorded."));
      } else if (candidate.trailer.nominalVehicleCapacity < input.requiredPeakCapacity) {
        reasons.push(reason(
          "capacity_insufficient",
          "blocker",
          `Trailer holds ${candidate.trailer.nominalVehicleCapacity}; this plan peaks at ${input.requiredPeakCapacity}.`
        ));
      }
    }
    if (input.driverPayEnabled && !candidate.payBasis) {
      reasons.push(reason("pay_policy_missing", "unknown", "Trip pay policy is not configured for this driver."));
    } else if (
      input.driverPayEnabled &&
      candidate.payBasis === "PerMile" &&
      input.plannedMiles == null
    ) {
      reasons.push(reason("mileage_basis_missing", "unknown", "Route miles are required for this driver's pay basis."));
    }
    reasons.push(reason(
      "proximity_unavailable",
      "info",
      "Driver proximity is not ranked because no authoritative shared location is available."
    ));
    const blocked = reasons.some(({ severity }) => severity === "blocker");
    const unknown = reasons.some(({ severity }) => severity === "unknown");
    return {
      driverId: candidate.driverId,
      driverName: candidate.driverName,
      availabilityStatus: candidate.availabilityStatus,
      truck: candidate.truck,
      trailer: candidate.trailer,
      capacitySlack: candidate.trailer?.nominalVehicleCapacity == null
        ? null
        : candidate.trailer.nominalVehicleCapacity - input.requiredPeakCapacity,
      payBasis: candidate.payBasis,
      eligibility: blocked ? "ineligible" : unknown ? "eligible_with_unknowns" : "eligible",
      recommended: false,
      reasons,
    };
  });
  rows.sort((left, right) => {
    const rank = { eligible: 0, eligible_with_unknowns: 1, ineligible: 2 } as const;
    const byEligibility = rank[left.eligibility] - rank[right.eligibility];
    if (byEligibility !== 0) return byEligibility;
    const leftSlack = left.capacitySlack == null || left.capacitySlack < 0
      ? Number.MAX_SAFE_INTEGER
      : left.capacitySlack;
    const rightSlack = right.capacitySlack == null || right.capacitySlack < 0
      ? Number.MAX_SAFE_INTEGER
      : right.capacitySlack;
    return leftSlack - rightSlack || left.driverName.localeCompare(right.driverName) || left.driverId.localeCompare(right.driverId);
  });
  const recommendedIndex = rows.findIndex(({ eligibility }) => eligibility !== "ineligible");
  return rows.map((row, index) => ({ ...row, recommended: index === recommendedIndex }));
}
