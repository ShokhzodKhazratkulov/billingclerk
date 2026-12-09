/**
 * Shared Trip Operations domain shapes.
 *
 * ZERO-SERVER-IMPORT MODULE. These types cross the API, React and pure-planning
 * boundaries, so this file may never import Prisma, db, withOrg, the Postgres
 * driver, or any other server-only module (defect class C-8).
 */
import type { Cents } from "../money";
import type { Role } from "../role-types";
import type {
  CompensationBasis,
  MovementStatus,
  TripStatus,
  TripStopStatus,
} from "./vocabulary";

export type TripActorRole = Role;

export interface TripStopPlan {
  id: string;
  sequence: number;
  status?: TripStopStatus;
}

/** `removedAt`, not status, is the movement tombstone. */
export interface TripMovementPlan {
  id: string;
  vehicleId: string;
  pickupStopId: string;
  deliveryStopId: string;
  capacityUnits: number;
  status?: MovementStatus;
  removedAt?: string | Date | null;
}

export type CapacityIssueCode =
  | "duplicate_stop_id"
  | "duplicate_stop_sequence"
  | "invalid_stop_sequence"
  | "duplicate_movement_id"
  | "duplicate_vehicle_movement"
  | "invalid_capacity_units"
  | "invalid_nominal_capacity"
  | "pickup_stop_missing"
  | "delivery_stop_missing"
  | "movement_stop_inactive"
  | "pickup_not_before_delivery"
  | "negative_onboard"
  | "nonzero_final_onboard"
  | "capacity_overflow"
  | "capacity_exceeded";

export interface CapacityIssue {
  code: CapacityIssueCode;
  message: string;
  movementId?: string;
  vehicleId?: string;
  stopId?: string;
}

export interface CapacityTimelinePoint {
  stopId: string;
  sequence: number;
  pickedUpUnits: number;
  deliveredUnits: number;
  onboardAfter: number;
  exceedsNominalCapacity: boolean;
}

export interface CapacityAnalysis {
  timeline: CapacityTimelinePoint[];
  activeMovementCount: number;
  peakOnboard: number;
  finalOnboard: number;
  nominalCapacity: number | null;
  capacityStatus: "skipped" | "within" | "exceeded" | "invalid";
  issues: CapacityIssue[];
}

export interface TripResourceReadiness {
  id: string | null;
  active: boolean | null;
}

export type PtiReadiness =
  | { state: "not-recorded" }
  | { state: "clear" }
  | { state: "blocked"; defectIds: string[] };

export interface CapacityOverrideInput {
  /**
   * The role that approved this override, AS RECORDED. Deliberately a bare
   * string: a role persisted at Ready may no longer be a role that can override
   * capacity at all, and silently discarding it here would make the refusal fall
   * back to a generic message. Authorization is exactly one thing — membership
   * in `capacityOverrideRoles` — and it is decided by the evaluator.
   */
  actorRole: string;
  reason: string | null;
}

/**
 * Why the capacity rule reached the verdict it did. One authoritative value
 * produced by the pure evaluator so the API refusal, the message, and the client
 * all read the SAME decision instead of re-deriving it.
 */
export type CapacityOverrideDisposition =
  /** Capacity was not exceeded, or no override was in play. */
  | "none"
  /** An authorized override with a reason was honored. */
  | "applied"
  /** A pinned override was retired because the plan it approved changed. */
  | "plan_changed"
  /** The approving role is not (or is no longer) allowed to override capacity. */
  | "role_not_permitted"
  /** An authorized role supplied no usable reason. */
  | "reason_missing";

export interface TripReadinessInput {
  activeLoadIds: string[];
  activePlanningCandidateIds: string[];
  activeVehicleIds: string[];
  stops: TripStopPlan[];
  movements: TripMovementPlan[];
  driver: TripResourceReadiness;
  truck: TripResourceReadiness;
  trailer: TripResourceReadiness & { nominalVehicleCapacity: number | null };
  resourceConflicts?: TripResourceConflict[];
  capacityOverrideRoles: TripActorRole[];
  requirePtiForRelease: boolean;
  settledLoadIds: string[];
  otherActiveTripLoadIds: string[];
  startedDirectWorkflowLoadIds: string[];
  pti: PtiReadiness;
  capacityOverride?: CapacityOverrideInput | null;
  /**
   * Set when a PERSISTED override was withheld from evaluation because the plan
   * it approved no longer exists. The evaluator needs this to say so rather than
   * blaming the approver's role for a plan change.
   */
  capacityOverrideRetired?: "plan_changed" | null;
}

export type ReadinessRuleCode =
  | "loads"
  | "planning_candidates"
  | "movement_stops"
  | "pickup_order"
  | "resources"
  | "settlement"
  | "trip_ownership"
  | "direct_workflow"
  | "capacity"
  | "pti";

export interface ReadinessCheck {
  code: ReadinessRuleCode;
  outcome: "pass" | "blocked" | "skipped" | "overridden";
  message: string;
  entityIds: string[];
}

export interface TripReadinessResult {
  ready: boolean;
  checks: ReadinessCheck[];
  blockers: ReadinessCheck[];
  capacity: CapacityAnalysis;
  capacityOverride: CapacityOverrideDisposition;
}

/**
 * A readiness result read from the database, carrying the digest of the plan it
 * was derived from plus the two ways a PERSISTED capacity override can fail to
 * carry: the plan moved, or its approving role no longer holds the right. Both
 * are derived from `capacityOverride` so they can never disagree with it.
 */
export interface TripReadinessSnapshot extends TripReadinessResult {
  capacityPlanDigest: string;
  capacityOverrideStale: boolean;
  capacityOverrideUnauthorized: boolean;
}

export interface TripMoneyLoad {
  id: string;
  compensation?: {
    allocatedGrossCents?: Cents | null;
    allocationStatus?: string | null;
  } | null;
}

export interface TripGrossLine {
  loadId: string;
  grossCents: Cents;
}

export interface TripEconomics {
  grossCents: Cents;
  grossByLoad: TripGrossLine[];
  driverPayCents: Cents | null;
  contributionCents: Cents | null;
}

export interface TripCompensationPolicyInput {
  id: string;
  basis: CompensationBasis;
  percentBps?: number | null;
  flatCents?: Cents | null;
  perVehicleCents?: Cents | null;
  perMileCents?: Cents | null;
  perStopCents?: Cents | null;
}

export interface TripCompensationContext {
  grossBasisCents: Cents;
  loadCount: number;
  vehicleCount: number;
  mileageBasisMiles: number | null;
  stopCount: number;
  manualDriverPayCents?: Cents | null;
}

export interface CompensationComponent {
  kind: "percentGross" | "flatTrip" | "flatLoad" | "vehicle" | "mile" | "stop" | "manual";
  amountCents: Cents;
  units?: number;
  rateCents?: Cents;
  percentBps?: number;
}

export interface TripCompensationCalculation {
  policyId: string | null;
  basis: TripCompensationPolicyInput["basis"];
  grossBasisCents: Cents;
  driverPayCents: Cents;
  contributionCents: Cents;
  components: CompensationComponent[];
}

export interface TripSummary {
  id: string;
  tripNumber: string;
  name: string | null;
  status: TripStatus;
  version: number;
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  plannedMiles: number | null;
  loadCount: number;
  stopCount: number;
  grossCents: Cents | null;
}

export interface TripMutationResponse {
  tripId: string;
  tripNumber: string;
  status: string;
  version: number;
  effect:
    | "created"
    | "load_added"
    | "load_removed"
    | "resources_assigned"
    | "plan_updated"
    | "stops_reordered"
    | "marked_ready"
    | "released"
    | "amended"
    | "acknowledged"
    | "started"
    | "stop_arrived"
    | "stop_departed"
    | "movement_picked_up"
    | "movement_delivered"
    | "all_delivered"
    | "completed"
    | "cancelled"
    | "compensation_confirmed"
    | "compensation_voided";
  subjectId?: string;
}

/** Serializable, client-safe projections for the Trip Operations workspace. */
export interface TripNamedResource {
  id: string;
  label: string;
  status: string;
}

export interface TripStopSummary {
  id: string;
  sequence: number;
  name: string;
  city: string | null;
  state: string | null;
  purpose: string | null;
  status: TripStopStatus;
  appointmentStartAt: string | null;
  appointmentEndAt: string | null;
  plannedArrivalAt: string | null;
  actualArrivalAt: string | null;
  actualDepartureAt: string | null;
}

export interface TripLoadSummary {
  id: string;
  loadNumber: string | null;
  customerName: string;
  status: string;
  vehicleCount: number;
  billingHref: string;
}

export interface TripListItem extends TripSummary {
  driver: TripNamedResource | null;
  truck: TripNamedResource | null;
  trailer: (TripNamedResource & { nominalVehicleCapacity: number }) | null;
  stops: TripStopSummary[];
  loads: TripLoadSummary[];
  vehicleCount: number;
  exceptionCount: number;
  /** Confirmed Trip compensation; null is unconfirmed/unknown, never zero. */
  estimatedDriverPayCents: Cents | null;
}

export interface TripMovementDetail {
  id: string;
  loadId: string;
  vehicleId: string;
  vehicleLabel: string;
  pickupStopId: string;
  deliveryStopId: string;
  capacityUnits: number;
  status: MovementStatus;
}

export interface TripDocumentDetail {
  id: string;
  loadId: string;
  loadNumber: string | null;
  filename: string | null;
  kind: string;
  source: string;
  createdAt: string;
  billingHref: string;
  emailHref: string | null;
}

export interface TripActivityDetail {
  id: string;
  command: string;
  channel: string;
  createdAt: string;
  versionAfter: number | null;
}

export interface TripCloseoutIssue {
  code:
    | "movement_incomplete"
    | "safety_exception"
    | "out_of_service_pti"
    | "required_pti"
    | "missing_delivery_evidence"
    | "missing_cod_report"
    /** A COD report exists for this Load but its delivery authority points at
     *  another Trip (or at Direct work). Its cash is NOT this Trip's, and the
     *  Load's own report obligation is not satisfied by it. */
    | "cod_report_outside_trip"
    | "missing_actual_miles"
    | "open_exception";
  message: string;
  loadId?: string;
  loadNumber?: string | null;
  subjectId?: string;
}

export interface TripCloseoutSummary {
  hardBlockers: TripCloseoutIssue[];
  warnings: TripCloseoutIssue[];
  actualMiles: number | null;
  cod: {
    requiredCount: number;
    reportedCount: number;
    reportedCents: Cents | null;
  };
  missingDocumentLoadIds: string[];
}

export interface TripDetail extends TripListItem {
  /** Identity of the exact route/economics substrate used by paid previews. */
  routeSourceFingerprint: string;
  startAnchor: { type: string | null; name: string | null; address: string | null } | null;
  endAnchor: { type: string | null; name: string | null; address: string | null } | null;
  actualStartAt: string | null;
  actualEndAt: string | null;
  releasedAt: string | null;
  driverAcknowledgedAt: string | null;
  allDeliveredAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  movements: TripMovementDetail[];
  documents: TripDocumentDetail[];
  activity: TripActivityDetail[];
  closeout: TripCloseoutSummary;
  capacity: CapacityAnalysis;
  /**
   * The SNAPSHOT shape, not the bare result: the plan digest and the two
   * override-retirement flags are part of the wire contract so a client can
   * render why an accepted override stopped applying.
   */
  readiness: TripReadinessSnapshot;
}

export type TripBuilderCandidateReasonCode =
  | "eligible_move_to_trip"
  | "cancelled_or_delivered"
  | "load_not_pending"
  | "already_in_trip"
  | "workflow_started"
  | "already_settled"
  | "vehicle_identity_missing"
  | "vehicle_manifest_incomplete";

export interface TripBuilderLoadCandidate {
  id: string;
  loadNumber: string | null;
  customerName: string;
  origin: string;
  destination: string;
  status: string;
  vehicleCount: number;
  activeVehicleCount: number;
  grossCents: Cents | null;
  billingHref: string;
  assignmentState: "selected_driver" | "unassigned";
  eligibility: {
    eligible: boolean;
    code: TripBuilderCandidateReasonCode;
    message: string;
  };
}

export interface TripBuilderPreviewStop {
  key: string;
  sequence: number;
  purpose: "Pickup" | "Delivery";
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  pickupCount: number;
  deliveryCount: number;
  onboardAfter: number;
}

export interface TripResourceConflict {
  resource: "driver" | "truck" | "trailer";
  code: "off_duty" | "trip_overlap" | "assigned_to_other_driver";
  message: string;
  tripId?: string;
  tripNumber?: string;
}

export interface TripBuilderCandidatesResponse {
  driver: {
    id: string;
    name: string;
    status: string;
    availabilityStatus: string;
    truckId: string | null;
    trailerId: string | null;
  };
  pickupDate: string;
  loads: TripBuilderLoadCandidate[];
  eligibleLoadIds: string[];
  preview: {
    stops: TripBuilderPreviewStop[];
    loadCount: number;
    vehicleCount: number;
    capacity: CapacityAnalysis;
  };
  resourceConflicts: TripResourceConflict[];
}

export type UnplannedFreightReasonCode =
  | "eligible"
  | "cancelled_or_delivered"
  | "already_in_trip"
  | "workflow_started"
  | "already_settled"
  | "directly_dispatched";

export interface UnplannedFreightItem {
  id: string;
  loadNumber: string | null;
  customerName: string;
  origin: string;
  destination: string;
  pickupDate: string | null;
  status: string;
  vehicleCount: number;
  grossCents: Cents | null;
  billingHref: string;
  eligibility: {
    eligible: boolean;
    code: UnplannedFreightReasonCode;
    message: string;
    moveRequired: boolean;
  };
}

export interface UnplannedFreightResponse {
  items: UnplannedFreightItem[];
  eligibleCount: number;
}
