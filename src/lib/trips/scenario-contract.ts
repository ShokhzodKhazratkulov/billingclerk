/**
 * Client-safe wire contract for the Trip what-if sandbox.
 *
 * ZERO-SERVER-IMPORT MODULE. Speculative candidates exist only in this request
 * and response shape. They are deliberately not Load-shaped and their UUIDs
 * can never be accepted by a Trip membership writer as Load ids.
 */
import { z } from "zod";
import type { Cents } from "@/lib/money";
import { MAX_ORDER_VEHICLES } from "@/lib/p6/vehicle-contract";
import { TRIP_COMPENSATION_DB_INT_MAX } from "./compensation";
import { tripBuilderQuerySchema } from "./contract";
import { tripLocationReceiptSchema } from "./location-search-contract";
import type {
  CapacityAnalysis,
  TripCompensationPolicyInput,
  TripResourceConflict,
} from "./types";

export const MAX_TRIP_SCENARIO_SOURCES = 250;
export const MAX_TRIP_SCENARIO_CANDIDATES = 12;

const entityIdSchema = tripBuilderQuerySchema.shape.driverId;
const pickupDateSchema = tripBuilderQuerySchema.shape.pickupDate;
const nullableText = (max: number) => z.string().trim().min(1).max(max).nullable();

export const tripScenarioLocationSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    address: nullableText(500),
    locationType: nullableText(80),
    latitude: z.number().finite().min(-90).max(90).nullable(),
    longitude: z.number().finite().min(-180).max(180).nullable(),
    storage: z.enum(["temporary", "permanent"]),
    receipt: tripLocationReceiptSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.latitude == null) !== (value.longitude == null)) {
      context.addIssue({
        code: "custom",
        path: [value.latitude == null ? "latitude" : "longitude"],
        message: "latitude and longitude must be supplied together",
      });
    }
  });

export const tripScenarioCandidateSchema = z
  .object({
    candidateId: z.string().uuid(),
    label: z.string().trim().min(1).max(120),
    pickup: tripScenarioLocationSchema,
    delivery: tripScenarioLocationSchema,
    vehicleCount: z.number().int().min(1).max(MAX_ORDER_VEHICLES),
    provisionalGrossCents: z
      .number()
      .int()
      .min(0)
      .max(TRIP_COMPENSATION_DB_INT_MAX)
      .nullable(),
  })
  .strict();

export const tripScenarioPreviewSchema = z
  .object({
    driverId: entityIdSchema,
    pickupDate: pickupDateSchema,
    truckId: entityIdSchema.nullable(),
    trailerId: entityIdSchema.nullable(),
    loadIds: z.array(entityIdSchema).max(MAX_TRIP_SCENARIO_SOURCES),
    candidates: z
      .array(tripScenarioCandidateSchema)
      .max(MAX_TRIP_SCENARIO_CANDIDATES),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.loadIds).size !== value.loadIds.length) {
      context.addIssue({
        code: "custom",
        path: ["loadIds"],
        message: "loadIds must be unique",
      });
    }
    const candidateIds = value.candidates.map(({ candidateId }) => candidateId);
    if (new Set(candidateIds).size !== candidateIds.length) {
      context.addIssue({
        code: "custom",
        path: ["candidates"],
        message: "candidateId values must be unique",
      });
    }
    const sourceCount = value.loadIds.length + value.candidates.length;
    if (sourceCount === 0) {
      context.addIssue({
        code: "custom",
        path: ["loadIds"],
        message: "Select a booked load or add a speculative candidate",
      });
    } else if (sourceCount > MAX_TRIP_SCENARIO_SOURCES) {
      context.addIssue({
        code: "custom",
        path: ["candidates"],
        message: `A scenario supports at most ${MAX_TRIP_SCENARIO_SOURCES} total sources`,
      });
    }
    const candidateGross = value.candidates.reduce(
      (total, candidate) => total + (candidate.provisionalGrossCents ?? 0),
      0
    );
    if (!Number.isSafeInteger(candidateGross)) {
      context.addIssue({
        code: "custom",
        path: ["candidates"],
        message: "Candidate gross exceeds safe integer cents",
      });
    }
  });

export type TripScenarioPreviewInput = z.infer<typeof tripScenarioPreviewSchema>;
export type TripScenarioCandidateInput = z.infer<typeof tripScenarioCandidateSchema>;

export type TripScenarioSourceRef =
  | { kind: "booked"; loadId: string }
  | { kind: "candidate"; candidateId: string };

export interface TripScenarioSourceRevision {
  driver: { id: string; updatedAt: string };
  truck: { id: string; updatedAt: string } | null;
  trailer: { id: string; updatedAt: string } | null;
  loads: Array<{
    id: string;
    updatedAt: string;
    compensationUpdatedAt: string | null;
    workflowUpdatedAt: string | null;
    vehicles: Array<{ id: string; updatedAt: string }>;
  }>;
}

export interface TripScenarioBookedLoad {
  id: string;
  loadNumber: string | null;
  customerName: string;
  origin: string;
  destination: string;
  activeVehicleCount: number;
  grossCents: Cents | null;
  billingHref: string;
}

export interface TripScenarioPreviewStop {
  key: string;
  sequence: number;
  purpose: "Pickup" | "Delivery";
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
  sourceRefs: TripScenarioSourceRef[];
  pickupUnits: number;
  deliveryUnits: number;
  onboardAfter: number;
}

export interface TripScenarioPreviewMovement {
  source: TripScenarioSourceRef;
  vehicleKey: string;
  pickupStopKey: string;
  deliveryStopKey: string;
  capacityUnits: 1;
}

export type TripScenarioPayStatus =
  | "ready"
  | "driver_pay_disabled"
  | "gross_incomplete"
  | "policy_missing"
  | "route_miles_required"
  | "manual_pay_required"
  | "policy_invalid";

export interface TripScenarioEconomics {
  bookedGrossCents: Cents | null;
  speculativeGrossCents: Cents | null;
  grossCents: Cents | null;
  bookedGrossCoverage: { known: number; total: number };
  speculativeGrossCoverage: { known: number; total: number };
  includesProvisionalMoney: boolean;
  projectedDriverPayCents: Cents | null;
  projectedContributionCents: Cents | null;
  payBasis: TripCompensationPolicyInput["basis"] | null;
  payStatus: TripScenarioPayStatus;
}

export interface TripScenarioPreview {
  /** Full what-if identity, including ephemeral candidates and paid route inputs. */
  scenarioFingerprint: string;
  /** Booked-only write proof; speculative candidates can never affect authorization. */
  bookedCommitFingerprint: string;
  bookedCommit: {
    capacity: CapacityAnalysis;
    resourceConflicts: TripResourceConflict[];
  };
  generatedAt: string;
  map: {
    publicToken: string | null;
    styleUrl: "mapbox://styles/mapbox/streets-v12";
  };
  driver: {
    id: string;
    name: string;
    status: string;
    availabilityStatus: string;
  };
  pickupDate: string;
  resources: {
    truckId: string | null;
    trailerId: string | null;
    nominalVehicleCapacity: number | null;
  };
  bookedLoads: TripScenarioBookedLoad[];
  candidates: TripScenarioCandidateInput[];
  sourceRevisions: TripScenarioSourceRevision;
  plan: {
    bookedLoadCount: number;
    candidateCount: number;
    vehicleCount: number;
    stops: TripScenarioPreviewStop[];
    movements: TripScenarioPreviewMovement[];
    capacity: CapacityAnalysis;
  };
  economics: TripScenarioEconomics;
  resourceConflicts: TripResourceConflict[];
  persistence: {
    bookedLoadIds: string[];
    candidatesAreEphemeral: true;
  };
}
