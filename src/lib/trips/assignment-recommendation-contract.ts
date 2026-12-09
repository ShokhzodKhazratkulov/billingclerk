/** Client-safe deterministic Trip assignment recommendation contract. */
import type { CompensationBasis } from "./vocabulary";

export type TripAssignmentRecommendationEligibility =
  | "eligible"
  | "eligible_with_unknowns"
  | "ineligible";

export type TripAssignmentRecommendationReasonCode =
  | "off_duty"
  | "driver_overlap"
  | "truck_overlap"
  | "trailer_overlap"
  | "truck_missing"
  | "trailer_missing"
  | "truck_out_of_service"
  | "trailer_out_of_service"
  | "capacity_missing"
  | "capacity_insufficient"
  | "pay_policy_missing"
  | "mileage_basis_missing"
  | "proximity_unavailable";

export interface TripAssignmentRecommendationReason {
  code: TripAssignmentRecommendationReasonCode;
  severity: "blocker" | "unknown" | "info";
  message: string;
}

export interface TripAssignmentRecommendation {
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
  capacitySlack: number | null;
  payBasis: CompensationBasis | null;
  eligibility: TripAssignmentRecommendationEligibility;
  recommended: boolean;
  reasons: TripAssignmentRecommendationReason[];
}

export interface TripAssignmentRecommendationsResponse {
  tripId: string;
  tripVersion: number;
  generatedAt: string;
  requiredPeakCapacity: number;
  driverLocationCoverage: "unavailable";
  recommendations: TripAssignmentRecommendation[];
}
