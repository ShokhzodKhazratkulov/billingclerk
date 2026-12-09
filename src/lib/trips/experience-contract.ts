/**
 * Client-safe, privacy-minimized contract for Trip usability telemetry.
 *
 * ZERO-SERVER-IMPORT MODULE. There is intentionally no metadata bag, message,
 * label, address, coordinate, customer, driver, VIN, or other free-text field.
 */
import { z } from "zod";

export const MAX_TRIP_EXPERIENCE_BATCH = 25;
export const MAX_TRIP_EXPERIENCE_DURATION_MS = 3_600_000;
export const MAX_TRIP_EXPERIENCE_COUNT = 250;
export const MAX_TRIP_EXPERIENCE_CANDIDATES = 12;

export const TRIP_EXPERIENCE_EVENT_NAMES = [
  "workspace_opened",
  "scenario_started",
  "booked_load_selection_changed",
  "candidate_changed",
  "scenario_preview_completed",
  "scenario_route_completed",
  "scenario_commit_completed",
  "route_optimization_completed",
  "opportunity_match_reviewed",
  "assignment_recommendation_reviewed",
  "late_stop_risk_reviewed",
] as const;
export type TripExperienceEventName =
  (typeof TRIP_EXPERIENCE_EVENT_NAMES)[number];

export const TRIP_EXPERIENCE_RESULT_CODES = [
  "shown",
  "started",
  "selected",
  "deselected",
  "added",
  "removed",
  "succeeded",
  "validation_failed",
  "stale",
  "failed",
  "incomplete",
  "rate_limited",
  "unchanged",
  "accepted",
  "dismissed",
  "no_results",
  "unavailable",
] as const;
export type TripExperienceResultCode =
  (typeof TRIP_EXPERIENCE_RESULT_CODES)[number];

export const TRIP_EXPERIENCE_RESULTS_BY_EVENT = {
  workspace_opened: ["shown"],
  scenario_started: ["started"],
  booked_load_selection_changed: ["selected", "deselected"],
  candidate_changed: ["added", "removed"],
  scenario_preview_completed: ["succeeded", "validation_failed", "stale", "failed"],
  scenario_route_completed: [
    "succeeded",
    "incomplete",
    "stale",
    "rate_limited",
    "failed",
  ],
  scenario_commit_completed: ["succeeded", "validation_failed", "stale", "failed"],
  route_optimization_completed: ["succeeded", "unchanged", "stale", "failed"],
  opportunity_match_reviewed: ["shown", "accepted", "dismissed", "no_results"],
  assignment_recommendation_reviewed: [
    "shown",
    "accepted",
    "dismissed",
    "unavailable",
  ],
  late_stop_risk_reviewed: ["shown", "dismissed", "unavailable"],
} as const satisfies Record<
  TripExperienceEventName,
  readonly TripExperienceResultCode[]
>;

const nullableCount = (max: number) =>
  z.number().int().min(0).max(max).nullable().default(null);
export const tripExperienceIdSchema = z.string().uuid();

export const tripExperienceEventSchema = z
  .object({
    eventId: tripExperienceIdSchema,
    sessionId: tripExperienceIdSchema.nullable().default(null),
    tripId: z.string().trim().min(1).max(100).nullable().default(null),
    eventName: z.enum(TRIP_EXPERIENCE_EVENT_NAMES),
    resultCode: z.enum(TRIP_EXPERIENCE_RESULT_CODES),
    durationMs: z
      .number()
      .int()
      .min(0)
      .max(MAX_TRIP_EXPERIENCE_DURATION_MS)
      .nullable()
      .default(null),
    loadCount: nullableCount(MAX_TRIP_EXPERIENCE_COUNT),
    candidateCount: nullableCount(MAX_TRIP_EXPERIENCE_CANDIDATES),
    stopCount: nullableCount(MAX_TRIP_EXPERIENCE_COUNT),
  })
  .strict()
  .superRefine((value, context) => {
    const allowed: readonly TripExperienceResultCode[] =
      TRIP_EXPERIENCE_RESULTS_BY_EVENT[value.eventName];
    if (!allowed.includes(value.resultCode)) {
      context.addIssue({
        code: "custom",
        path: ["resultCode"],
        message: `${value.resultCode} is not valid for ${value.eventName}`,
      });
    }
  });

export const tripExperienceBatchSchema = z
  .object({
    events: z
      .array(tripExperienceEventSchema)
      .min(1)
      .max(MAX_TRIP_EXPERIENCE_BATCH),
  })
  .strict()
  .superRefine((value, context) => {
    const ids = value.events.map(({ eventId }) => eventId);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: ["events"],
        message: "eventId values must be unique within a batch",
      });
    }
  });

export type TripExperienceEventInput = z.infer<typeof tripExperienceEventSchema>;
export type TripExperienceBatchInput = z.infer<typeof tripExperienceBatchSchema>;

export interface TripExperienceBatchReceipt {
  acceptedCount: number;
  recordedCount: number;
  duplicateCount: number;
}
