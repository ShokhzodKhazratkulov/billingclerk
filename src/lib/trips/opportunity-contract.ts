/**
 * Client-safe contract for Trip opportunity filling.
 *
 * ZERO-SERVER-IMPORT MODULE. This is a read-only projection over freight that
 * already exists in Haulspan.
 */
import type { Cents } from "../money";

export type TripOpportunityBlockerCode =
  | "trip_not_planning"
  | "trip_already_settled"
  | "trip_window_missing"
  | "trip_route_incomplete"
  | "trip_capacity_missing"
  | "trip_capacity_invalid"
  | "trip_capacity_exceeded"
  | "driver_missing"
  | "driver_inactive"
  | "truck_missing"
  | "truck_inactive"
  | "trailer_missing"
  | "trailer_inactive"
  | "resource_conflict";

export type TripOpportunityExclusionCode =
  | "load_status_not_available"
  | "load_directly_dispatched"
  | "load_workflow_started"
  | "load_already_settled"
  | "pickup_appointment_missing"
  | "delivery_appointment_missing"
  | "pickup_before_trip_window"
  | "pickup_after_trip_window"
  | "delivery_after_trip_window"
  | "appointment_order_invalid"
  | "vehicle_identity_missing"
  | "vehicle_manifest_mismatch"
  | "coordinates_missing"
  | "capacity_exceeded"
  | "capacity_plan_invalid"
  | "route_point_limit";

export type TripOpportunityCoverageReason =
  | "confirmed_gross_missing"
  | "trip_gross_incomplete"
  | "driver_pay_disabled"
  | "compensation_policy_missing"
  | "compensation_policy_invalid"
  | "deadhead_unavailable"
  | "capacity_utilization_unavailable"
  | "incremental_distance_not_positive";

export interface TripOpportunityReason<TCode extends string> {
  code: TCode;
  message: string;
}

export interface TripOpportunityFact<T> {
  value: T | null;
  coverage:
    | { state: "covered"; reason: null }
    | { state: "unknown"; reason: TripOpportunityCoverageReason };
}

export interface TripOpportunityLoadRef {
  loadId: string;
  loadNumber: string | null;
  customerName: string;
  origin: string;
  destination: string;
  pickupDate: string | null;
  promisedDeliveryDate: string | null;
  vehicleCount: number;
  billingHref: string;
}

export interface TripOpportunityExcluded extends TripOpportunityLoadRef {
  reasons: Array<TripOpportunityReason<TripOpportunityExclusionCode>>;
}

export interface TripOpportunityMetrics {
  incrementalDistanceMeters: number;
  incrementalMiles: number;
  incrementalDurationSeconds: number;
  deadheadReductionMeters: TripOpportunityFact<number>;
  emptySlotMeterUnitsReduction: TripOpportunityFact<number>;
  confirmedGrossCents: TripOpportunityFact<Cents>;
  incrementalContributionCents: TripOpportunityFact<Cents>;
  grossPerIncrementalMileCents: TripOpportunityFact<Cents>;
  contributionPerIncrementalMileCents: TripOpportunityFact<Cents>;
}

export interface TripOpportunityCandidate extends TripOpportunityLoadRef {
  rank: number;
  pickupInsertIndex: number;
  deliveryInsertIndex: number;
  metrics: TripOpportunityMetrics;
  reasons: Array<TripOpportunityReason<"route_fit" | "capacity_fit" | "economics_covered">>;
}

export interface TripOpportunityBaseline {
  totalDistanceMeters: number;
  totalMiles: number;
  totalDurationSeconds: number;
  deadheadDistanceMeters: TripOpportunityFact<number>;
  emptySlotMeterUnits: TripOpportunityFact<number>;
}

export interface TripOpportunityPoolSummary {
  consideredCount: number;
  eligibleCount: number;
  excludedCount: number;
  exactEvaluatedCount: number;
  exactCandidateLimit: number;
  truncated: boolean;
}

interface TripOpportunityEnvelope {
  tripId: string;
  tripVersion: number;
  sourceFingerprint: string;
  generatedAt: string;
  source: "available_haulspan_loads";
  cache: "private_no_store";
}

export interface TripOpportunityReady extends TripOpportunityEnvelope {
  status: "ready";
  provider: "mapbox" | null;
  providerRequestCount: number;
  baseline: TripOpportunityBaseline | null;
  pool: TripOpportunityPoolSummary;
  opportunities: TripOpportunityCandidate[];
  excluded: TripOpportunityExcluded[];
}

export interface TripOpportunityUnavailable extends TripOpportunityEnvelope {
  status: "unavailable";
  provider: null;
  providerRequestCount: 0;
  blockers: Array<TripOpportunityReason<TripOpportunityBlockerCode>>;
}

export type TripOpportunityResponse =
  | TripOpportunityReady
  | TripOpportunityUnavailable;
