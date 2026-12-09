/**
 * Trip Operations wire contracts.
 *
 * ZERO-SERVER-IMPORT MODULE. Routes, hooks and UI share these schemas so the
 * server does not accept a broader mutation than the client presents (C-2).
 */
import { z } from "zod";
import { tripNameSchema, tripStatusSchema } from "./vocabulary";
import { tripLocationReceiptSchema } from "./location-search-contract";

export const tripEntityIdSchema = z.string().trim().min(1).max(191);
export const tripExpectedVersionSchema = z.number().int().nonnegative();
export const tripRequestIdSchema = z.string().trim().min(1).max(191);
export const tripPlanningCandidateSelectionSchema = z
  .object({
    id: tripEntityIdSchema,
    expectedVersion: tripExpectedVersionSchema.min(1),
  })
  .strict();
export const tripPlanningCandidateSelectionsSchema = z
  .array(tripPlanningCandidateSelectionSchema)
  .max(12)
  .default([])
  .superRefine((selections, context) => {
    const ids = selections.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", message: "candidateSelections must contain unique ids" });
    }
  });
const isoTimestampSchema = z.string().datetime();
const dateDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");

export const tripAnchorSchema = z
  .object({
    type: z.string().trim().min(1).max(50).nullable().optional(),
    name: z.string().trim().min(1).max(120).nullable().optional(),
    address: z.string().trim().min(1).max(500).nullable().optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const hasText = [value.type, value.name, value.address].some(
      (entry) => typeof entry === "string" && entry.length > 0
    );
    const hasCoordinates = value.latitude != null && value.longitude != null;
    if (!hasText && !hasCoordinates) {
      context.addIssue({ code: "custom", message: "Anchor must include a label, address, or coordinates" });
    }
    if ((value.latitude == null) !== (value.longitude == null)) {
      context.addIssue({ code: "custom", message: "Anchor coordinates must include both latitude and longitude" });
    }
  });

export const createTripInputSchema = z
  .object({
    requestId: tripRequestIdSchema,
    name: tripNameSchema.optional(),
    driverId: tripEntityIdSchema.nullable().optional(),
    truckId: tripEntityIdSchema.nullable().optional(),
    trailerId: tripEntityIdSchema.nullable().optional(),
    plannedStartAt: isoTimestampSchema.nullable().optional(),
    plannedEndAt: isoTimestampSchema.nullable().optional(),
    startAnchor: tripAnchorSchema.nullable().optional(),
    endAnchor: tripAnchorSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.plannedStartAt &&
      value.plannedEndAt &&
      Date.parse(value.plannedStartAt) > Date.parse(value.plannedEndAt)
    ) {
      context.addIssue({
        code: "custom",
        path: ["plannedEndAt"],
        message: "plannedEndAt must not precede plannedStartAt",
      });
    }
  });

/** Public shell-create boundary. Durable anchors come only from signed,
 * permanent provider receipts; raw client coordinates never reach Prisma. */
export const createTripWireInputSchema = z
  .object({
    requestId: tripRequestIdSchema,
    name: tripNameSchema.optional(),
    driverId: tripEntityIdSchema.nullable().optional(),
    truckId: tripEntityIdSchema.nullable().optional(),
    trailerId: tripEntityIdSchema.nullable().optional(),
    plannedStartAt: isoTimestampSchema.nullable().optional(),
    plannedEndAt: isoTimestampSchema.nullable().optional(),
    startAnchorReceipt: tripLocationReceiptSchema.nullable().optional(),
    endAnchorReceipt: tripLocationReceiptSchema.nullable().optional(),
    candidateSelections: tripPlanningCandidateSelectionsSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.plannedStartAt &&
      value.plannedEndAt &&
      Date.parse(value.plannedStartAt) > Date.parse(value.plannedEndAt)
    ) {
      context.addIssue({
        code: "custom",
        path: ["plannedEndAt"],
        message: "plannedEndAt must not precede plannedStartAt",
      });
    }
  });

export const tripMutationEnvelopeSchema = z
  .object({
    requestId: tripRequestIdSchema,
    expectedVersion: tripExpectedVersionSchema,
  })
  .strict();

export const tripLoadMutationSchema = tripMutationEnvelopeSchema.extend({
  loadId: tripEntityIdSchema,
  reason: z.string().trim().min(1).max(500).optional(),
});

export const tripAssignmentSchema = tripMutationEnvelopeSchema.extend({
  driverId: tripEntityIdSchema.nullable(),
  truckId: tripEntityIdSchema.nullable(),
  trailerId: tripEntityIdSchema.nullable(),
});

const tripAnchorMutationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }).strict(),
  z.object({ action: z.literal("clear") }).strict(),
  z.object({
    action: z.literal("replace"),
    receipt: tripLocationReceiptSchema,
  }).strict(),
]);

export const tripPlanUpdateSchema = tripMutationEnvelopeSchema
  .extend({
    name: tripNameSchema.nullable().optional(),
    plannedStartAt: isoTimestampSchema.nullable(),
    plannedEndAt: isoTimestampSchema.nullable(),
    startAnchor: tripAnchorMutationSchema,
    endAnchor: tripAnchorMutationSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.plannedStartAt &&
      value.plannedEndAt &&
      Date.parse(value.plannedStartAt) > Date.parse(value.plannedEndAt)
    ) {
      context.addIssue({
        code: "custom",
        path: ["plannedEndAt"],
        message: "plannedEndAt must not precede plannedStartAt",
      });
    }
  });

export const tripStopReorderSchema = tripMutationEnvelopeSchema.extend({
  stopIds: z
    .array(tripEntityIdSchema)
    .min(1)
    .max(250)
    .superRefine((ids, context) => {
      if (new Set(ids).size !== ids.length) {
        context.addIssue({ code: "custom", message: "stopIds must be unique" });
      }
    }),
});

export const tripBuilderQuerySchema = z
  .object({
    driverId: tripEntityIdSchema,
    pickupDate: dateDaySchema,
    truckId: tripEntityIdSchema.optional(),
    trailerId: tripEntityIdSchema.optional(),
  })
  .strict();

export const tripBuilderCreateSchema = z
  .object({
    requestId: tripRequestIdSchema,
    /** Opaque proof of only the booked facts this write will persist. */
    bookedCommitFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    driverId: tripEntityIdSchema,
    pickupDate: dateDaySchema,
    loadIds: z
      .array(tripEntityIdSchema)
      .min(1)
      .max(250)
      .superRefine((ids, context) => {
        if (new Set(ids).size !== ids.length) {
          context.addIssue({ code: "custom", message: "loadIds must be unique" });
        }
      }),
    name: tripNameSchema.optional(),
    truckId: tripEntityIdSchema.nullable(),
    trailerId: tripEntityIdSchema.nullable(),
    candidateSelections: tripPlanningCandidateSelectionsSchema,
  })
  .strict();

export const tripReadySchema = tripMutationEnvelopeSchema.extend({
  capacityOverrideReason: z.string().trim().min(1).max(500).nullable().optional(),
});

export const tripReleaseSchema = tripMutationEnvelopeSchema;

const tripAmendmentBase = {
  requestId: tripRequestIdSchema,
  expectedVersion: tripExpectedVersionSchema,
  reason: z.string().trim().min(3).max(500),
};

export const tripAmendSchema = z.discriminatedUnion("action", [
  z.object({
    ...tripAmendmentBase,
    action: z.literal("reopen_planning"),
  }).strict(),
  z.object({
    ...tripAmendmentBase,
    action: z.literal("reorder_stops"),
    stopIds: z.array(tripEntityIdSchema).min(1).max(250),
  }).strict(),
  z.object({
    ...tripAmendmentBase,
    action: z.literal("cancel_stop"),
    stopId: tripEntityIdSchema,
  }).strict(),
]).superRefine((value, context) => {
  if (
    value.action === "reorder_stops" &&
    new Set(value.stopIds).size !== value.stopIds.length
  ) {
    context.addIssue({ code: "custom", path: ["stopIds"], message: "stopIds must be unique" });
  }
});

const tripExecutionBase = {
  workflowCapability: z.literal("driver-workflow-v2").optional(),
  requestId: tripRequestIdSchema,
  expectedVersion: tripExpectedVersionSchema,
  deviceId: tripEntityIdSchema.nullable().optional(),
  clientTimestamp: isoTimestampSchema.nullable().optional(),
  location: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }).strict().nullable().optional(),
};

export const tripExecutionSchema = z.discriminatedUnion("command", [
  z.object({ ...tripExecutionBase, command: z.literal("acknowledge") }).strict(),
  z.object({ ...tripExecutionBase, command: z.literal("start") }).strict(),
  z.object({
    ...tripExecutionBase,
    command: z.enum(["arrive_stop", "depart_stop"]),
    stopId: tripEntityIdSchema,
  }).strict(),
  z.object({
    ...tripExecutionBase,
    command: z.enum(["pickup_movement", "deliver_movement"]),
    movementId: tripEntityIdSchema,
  }).strict(),
]);

export const tripCompleteSchema = tripMutationEnvelopeSchema.extend({
  actualMiles: z.number().int().nonnegative().max(10_000_000).nullable().optional(),
  overrideReason: z.string().trim().min(3).max(500).nullable().optional(),
});

export const tripCancelSchema = tripMutationEnvelopeSchema.extend({
  reason: z.string().trim().min(1).max(500),
});

export const tripListQuerySchema = z
  .object({
    status: tripStatusSchema.optional(),
    driverId: tripEntityIdSchema.optional(),
    plannedFrom: isoTimestampSchema.optional(),
    plannedTo: isoTimestampSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.plannedFrom &&
      value.plannedTo &&
      Date.parse(value.plannedFrom) > Date.parse(value.plannedTo)
    ) {
      context.addIssue({
        code: "custom",
        path: ["plannedTo"],
        message: "plannedTo must not precede plannedFrom",
      });
    }
  });

export type CreateTripInput = z.infer<typeof createTripInputSchema>;
export type CreateTripWireInput = z.infer<typeof createTripWireInputSchema>;
export type TripPlanningCandidateSelection = z.infer<typeof tripPlanningCandidateSelectionSchema>;
export type TripMutationEnvelope = z.infer<typeof tripMutationEnvelopeSchema>;
export type TripLoadMutation = z.infer<typeof tripLoadMutationSchema>;
export type TripAssignment = z.infer<typeof tripAssignmentSchema>;
export type TripPlanUpdateInput = z.infer<typeof tripPlanUpdateSchema>;
export type TripStopReorder = z.infer<typeof tripStopReorderSchema>;
export type TripBuilderQuery = z.infer<typeof tripBuilderQuerySchema>;
export type TripBuilderCreateInput = z.infer<typeof tripBuilderCreateSchema>;
export type TripReadyInput = z.infer<typeof tripReadySchema>;
export type TripReleaseInput = z.infer<typeof tripReleaseSchema>;
export type TripAmendInput = z.infer<typeof tripAmendSchema>;
export type TripExecutionInput = z.infer<typeof tripExecutionSchema>;
export type TripCompleteInput = z.infer<typeof tripCompleteSchema>;
export type TripCancelInput = z.infer<typeof tripCancelSchema>;
export type TripListQuery = z.infer<typeof tripListQuerySchema>;
