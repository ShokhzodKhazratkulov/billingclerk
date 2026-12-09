/** Client-safe contracts for durable, planning-only Trip candidates. */
import { z } from "zod";
import type { Cents } from "@/lib/money";
import { MAX_ORDER_VEHICLES } from "@/lib/p6/vehicle-contract";
import { TRIP_COMPENSATION_DB_INT_MAX } from "./compensation";
import {
  tripEntityIdSchema,
  tripExpectedVersionSchema,
  tripRequestIdSchema,
} from "./contract";
import { tripLocationReceiptSchema, type TripLocationFacts } from "./location-search-contract";
import type { TripScenarioCandidateInput } from "./scenario-contract";

export const TRIP_PLANNING_CANDIDATE_STATUSES = ["Active", "Dismissed"] as const;
export type TripPlanningCandidateStatus = (typeof TRIP_PLANNING_CANDIDATE_STATUSES)[number];

export const TRIP_PLANNING_CANDIDATE_COMMANDS = [
  "create",
  "update",
  "attach",
  "dismiss",
] as const;
export type TripPlanningCandidateCommand = (typeof TRIP_PLANNING_CANDIDATE_COMMANDS)[number];

const nullableText = (max: number) => z.string().trim().min(1).max(max).nullable();
const candidateVersionSchema = tripExpectedVersionSchema.min(1);
const provisionalGrossSchema = z.number().int().min(0).max(TRIP_COMPENSATION_DB_INT_MAX).nullable();
const capacityUnitsSchema = z.number().int().min(1).max(MAX_ORDER_VEHICLES);

export const tripPlanningCandidateCreateSchema = z.object({
  requestId: tripRequestIdSchema,
  tripId: tripEntityIdSchema.nullable().optional(),
  label: z.string().trim().min(1).max(120),
  reference: nullableText(191).optional(),
  notes: nullableText(2_000).optional(),
  pickupReceipt: tripLocationReceiptSchema,
  deliveryReceipt: tripLocationReceiptSchema,
  provisionalGrossCents: provisionalGrossSchema.optional(),
  capacityUnits: capacityUnitsSchema,
}).strict();

const mutationBase = {
  requestId: tripRequestIdSchema,
  expectedVersion: candidateVersionSchema,
};

export const tripPlanningCandidateMutationSchema = z.discriminatedUnion("action", [
  z.object({
    ...mutationBase,
    action: z.literal("update"),
    label: z.string().trim().min(1).max(120),
    reference: nullableText(191),
    notes: nullableText(2_000),
    provisionalGrossCents: provisionalGrossSchema,
    capacityUnits: capacityUnitsSchema,
    pickupReceipt: tripLocationReceiptSchema,
    deliveryReceipt: tripLocationReceiptSchema,
  }).strict(),
  z.object({
    ...mutationBase,
    action: z.literal("attach"),
    tripId: tripEntityIdSchema.nullable(),
  }).strict(),
  z.object({
    ...mutationBase,
    action: z.literal("dismiss"),
  }).strict(),
]);

export const tripPlanningCandidateListSchema = z.object({
  scope: z.enum(["all", "unassigned", "trip"]).default("all"),
  tripId: tripEntityIdSchema.optional(),
  status: z.enum(TRIP_PLANNING_CANDIDATE_STATUSES).default("Active"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: tripEntityIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.scope === "trip" && !value.tripId) {
    context.addIssue({ code: "custom", path: ["tripId"], message: "tripId is required for trip scope" });
  }
  if (value.scope !== "trip" && value.tripId) {
    context.addIssue({ code: "custom", path: ["tripId"], message: "tripId is valid only for trip scope" });
  }
});

export type TripPlanningCandidateCreateInput = z.infer<typeof tripPlanningCandidateCreateSchema>;
export type TripPlanningCandidateMutationInput = z.infer<typeof tripPlanningCandidateMutationSchema>;
export type TripPlanningCandidateListInput = z.infer<typeof tripPlanningCandidateListSchema>;

export type TripPlanningCandidateEffect =
  | "created"
  | "updated"
  | "attached"
  | "detached"
  | "dismissed";

export interface TripPlanningCandidateReceipt {
  candidateId: string;
  status: TripPlanningCandidateStatus;
  version: number;
  tripId: string | null;
  effect: TripPlanningCandidateEffect;
}

export type TripPlanningCandidateFailureCode =
  | "idempotency_collision"
  | "candidate_not_found"
  | "candidate_not_active"
  | "candidate_stale"
  | "candidate_cursor_invalid"
  | "candidate_trip_not_found"
  | "candidate_trip_not_planning"
  | "candidate_location_invalid"
  | "candidate_location_not_permanent";

export interface TripPlanningCandidateFailure {
  ok: false;
  code: TripPlanningCandidateFailureCode;
  message: string;
  currentVersion?: number;
}

export type TripPlanningCandidateWriteResult =
  | { ok: true; receipt: TripPlanningCandidateReceipt }
  | TripPlanningCandidateFailure;

export interface TripPlanningCandidateLocation extends TripLocationFacts {
  provider: "mapbox";
  mapboxId: string;
}

export interface TripPlanningCandidateView {
  id: string;
  tripId: string | null;
  status: TripPlanningCandidateStatus;
  version: number;
  label: string;
  reference: string | null;
  notes: string | null;
  pickup: TripPlanningCandidateLocation;
  delivery: TripPlanningCandidateLocation;
  provisionalGrossCents: Cents | null;
  capacityUnits: number;
  dismissedAt: string | null;
  createdAt: string;
  updatedAt: string;
  planningState: "available" | "trip_not_planning" | "dismissed";
  /** Ready to pass to the scenario preview without client-authored facts. */
  scenarioCandidate: TripScenarioCandidateInput | null;
}

export interface TripPlanningCandidateListResponse {
  items: TripPlanningCandidateView[];
  nextCursor: string | null;
  cache: "private_no_store";
}
