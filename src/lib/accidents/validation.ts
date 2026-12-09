import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import {
  ACCIDENT_PATCH_ACTIONS,
  ACCIDENT_TEXT_LIMITS,
  ADJUDICATION_FIELDS,
  DRIVER_CONDITIONS,
  MAX_COUNT,
  OCCURRED_TIME_RE,
  PREVENTABILITIES,
} from "./vocabulary";

const id = z.string().trim().min(1).max(100);
const optionalId = id.nullable().optional();
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === "" ? null : value))
    .optional();
const dayString = z
  .string()
  .refine((value) => parseDateDayStrict(value) !== null, {
    message: "Use YYYY-MM-DD",
  });
const count = z.number().int().min(0).max(MAX_COUNT);

const factShape = {
  occurredOn: dayString,
  occurredTime: z
    .string()
    .regex(OCCURRED_TIME_RE, "Use HH:MM (24h)")
    .nullable()
    .optional(),
  state: optionalText(ACCIDENT_TEXT_LIMITS.state),
  city: optionalText(ACCIDENT_TEXT_LIMITS.city),
  locationNote: optionalText(ACCIDENT_TEXT_LIMITS.locationNote),
  driverId: optionalId,
  driverNameSnapshot: optionalText(ACCIDENT_TEXT_LIMITS.driverNameSnapshot),
  truckId: optionalId,
  trailerId: optionalId,
  tripId: optionalId,
  loadId: optionalId,
  fatalities: count,
  injuries: count,
  towAway: z.boolean(),
  hazmatRelease: z.boolean(),
  driverCondition: z.enum(DRIVER_CONDITIONS),
  policeAgency: optionalText(ACCIDENT_TEXT_LIMITS.policeAgency),
  policeReportNumber: optionalText(ACCIDENT_TEXT_LIMITS.policeReportNumber),
  driverReceivedMovingTrafficCitationWithin32Hours: z.boolean(),
  operatedOnPublicRoadInCommerce: z.boolean().nullable(),
  part382CoveredAndSafetySensitive: z.boolean().nullable(),
  excludedActivityOnly: z.boolean().nullable(),
  narrative: optionalText(ACCIDENT_TEXT_LIMITS.narrative),
};

const adjudicationShape = {
  preventability: z.enum(PREVENTABILITIES).nullable().optional(),
  drugTestRequired: z.boolean().optional(),
  drugTestCompletedOn: dayString.nullable().optional(),
};

export const accidentFactsSchema = z
  .object({ ...factShape, ...adjudicationShape })
  .strict();
export const accidentCreateSchema = accidentFactsSchema.extend({
  requestId: z.uuid(),
});
export type AccidentCreateInput = z.infer<typeof accidentCreateSchema>;

const updateShape = accidentFactsSchema.partial();
export const accidentPatchSchema = z.discriminatedUnion("action", [
  updateShape
    .extend({
      action: z.literal("update"),
      expectedVersion: z.number().int().nonnegative(),
    })
    .refine((value) => Object.keys(value).length > 2, {
      message: "Nothing to update",
    }),
  z
    .object({
      action: z.literal("archive"),
      expectedVersion: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("restore"),
      expectedVersion: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type AccidentPatch = z.infer<typeof accidentPatchSchema>;
export type AccidentFactPatch = Omit<
  Extract<AccidentPatch, { action: "update" }>,
  "action" | "expectedVersion"
>;
export const ACCIDENT_PATCH_ACTION_LIST = ACCIDENT_PATCH_ACTIONS;

export const accidentListQuerySchema = z
  .object({
    driverId: id.optional(),
    truckId: id.optional(),
    loadId: id.optional(),
    tripId: id.optional(),
    from: dayString.optional(),
    to: dayString.optional(),
    recordable: z
      .enum(["0", "1"])
      .optional()
      .transform((value) =>
        value === undefined ? undefined : value === "1"
      ),
    includeArchived: z
      .enum(["0", "1"])
      .default("0")
      .transform((value) => value === "1"),
    cursor: id.optional(),
    take: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: "from must be <= to",
    path: ["to"],
  });
export type AccidentListQuery = z.infer<typeof accidentListQuerySchema>;

export const accidentExportQuerySchema = z
  .object({
    from: dayString.optional(),
    to: dayString.optional(),
    recordableOnly: z
      .enum(["0", "1"])
      .default("1")
      .transform((value) => value === "1"),
  })
  .strict();

export const seedClaimSchema = z
  .object({ expectedVersion: z.number().int().nonnegative() })
  .strict();

export function stripAdjudication<T extends Record<string, unknown>>(
  body: T,
  role: string | null | undefined
): Omit<T, (typeof ADJUDICATION_FIELDS)[number]> | T {
  if (role === "owner" || role === "admin") return body;
  const output: Record<string, unknown> = { ...body };
  for (const key of ADJUDICATION_FIELDS) delete output[key];
  return output as Omit<T, (typeof ADJUDICATION_FIELDS)[number]>;
}
