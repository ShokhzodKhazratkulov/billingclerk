/**
 * PTI input validation — two layers, matching the repo's eBOL precedent
 * (inspectionDamageCreateSchema for SHAPE, addInspectionDamage's caller for
 * BUSINESS state):
 *
 *  1. Wire-SHAPE zod schemas (ptiSubmitSchema, ptiPhotoFieldsSchema) — is this
 *     a well-formed request? Runs at the API boundary.
 *  2. validatePtiItemsAgainstTemplate — a pure, ZERO-import business
 *     validator: does this answer set match a REAL template, totally (every
 *     template item answered exactly once, no unknown keys), and does every
 *     critical Fail carry a note? Runs inside submitPti against the actual
 *     PtiChecklistTemplate.sections the driver was handed.
 *
 * Kept OUT of validation.ts deliberately: that file is pinned at its LOC
 * ceiling (scripts/check-loc.mjs ALLOWLIST) and must not grow.
 */
import { toDayStringInTimeZone } from "@/lib/date-utils";
import {
  PTI_DEFECT_SEVERITIES,
  PTI_ITEM_RESULTS,
  PTI_PRIOR_REVIEW_DISPOSITIONS,
  PTI_TYPES,
  type PtiChecklistSectionDef,
  type PtiDefectSeverity,
  type PtiItemResultValue,
} from "@/lib/mobile/pti-contract";
import { clientMutationIdSchema } from "@/lib/validation";
import { ptiSubmitPhotosSchema } from "@/lib/pti-submit-evidence";
import { z } from "zod";

/** Absent (formData.get returns null when the part was never sent) or
 *  empty-string multipart field → undefined; anything else passed through
 *  for the inner schema to validate. Mirrors /api/inspect/photo's
 *  `formData.get("x") || undefined` idiom for optional text parts. The
 *  null case matters: PtiPhoto's sectionKey/itemKey are legitimately BOTH
 *  absent for a whole-inspection photo, and z.string().optional() only
 *  tolerates undefined, not null — omitting this null check would 400 the
 *  most common photo-attach shape. */
const optionalTrimmed = (max: number) =>
  z.preprocess(
    (v) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v),
    z.string().trim().max(max).optional()
  );

/** Absent/empty/null multipart numeric field → null; a present value must
 *  coerce to a finite number within range or the whole request is a 400. */
const optionalNumber = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === null || v === undefined || v === "" ? null : v),
    z.coerce.number().min(min).max(max).nullable()
  );

export const ptiItemInputSchema = z.object({
  sectionKey: z.string().min(1).max(60),
  itemKey: z.string().min(1).max(60),
  result: z.enum(PTI_ITEM_RESULTS),
  note: z.string().trim().max(500).optional().nullable(),
  severity: z.enum(PTI_DEFECT_SEVERITIES).optional().nullable(),
});

export type PtiItemInput = z.infer<typeof ptiItemInputSchema>;

/** items travels as a JSON-stringified multipart text part (FormData has no
 *  native array type) — parse before validating the array shape. A parse
 *  failure or non-string input fails validation cleanly rather than
 *  throwing (JSON.parse itself would throw uncaught). */
const itemsFromForm = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}, z.array(ptiItemInputSchema).min(1, "At least one checklist item is required").max(200));

/** An OPTIONAL JSON-stringified multipart part. Same reasoning as
 *  `itemsFromForm` (FormData has no array type), plus the absent-part
 *  handling `optionalTrimmed` documents: formData.get() returns `null` for a
 *  part that was never sent, and only `undefined` satisfies `.optional()`.
 *  A malformed body fails validation cleanly rather than throwing. */
const optionalJsonFromForm = <T extends z.ZodTypeAny>(inner: T) =>
  z.preprocess((v) => {
    if (v === null || v === undefined || v === "") return undefined;
    if (typeof v !== "string") return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }, inner.optional());

/** Parsed after replay lookup: a previously accepted report stays accepted. */
export const ptiSubmitPhotosFromFormSchema = optionalJsonFromForm(ptiSubmitPhotosSchema);

/** One zone's dwell time. TELEMETRY ONLY — the server never gates on it. */
export const ptiZoneTimingSchema = z.object({
  zoneKey: z.string().trim().min(1).max(60),
  enteredAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "enteredAt must be a valid timestamp"),
  /** NULLABLE: a zone can be entered and never cleared — a conditional zone
   *  the driver marked N/A, or a walk he abandoned and resumed. Stored as-is
   *  rather than coerced, so the record never claims a dwell time that did
   *  not happen. */
  clearedAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "clearedAt must be a valid timestamp")
    .nullable(),
});

export type PtiZoneTimingInput = z.infer<typeof ptiZoneTimingSchema>;

/** 49 CFR 396.13 review of the previous report, posted with today's
 *  submission and covered by the same signature. Business validation (do
 *  these defect ids belong to that report, does a StillPresent match a Fail)
 *  is NOT here — it needs the DB, and lives in pti-prior-review.ts. */
export const ptiPriorReviewSchema = z.object({
  inspectionId: z.string().min(1).max(120),
  dispositions: z
    .array(
      z.object({
        defectId: z.string().min(1).max(120),
        disposition: z.enum(PTI_PRIOR_REVIEW_DISPOSITIONS),
      })
    )
    .max(100),
});

export const ptiTimeZoneSchema = z
  .string()
  .trim()
  .min(1, "timeZone is required")
  .max(100)
  .refine((timeZone) => {
    try {
      toDayStringInTimeZone(new Date(0), timeZone);
      return true;
    } catch {
      return false;
    }
  }, "timeZone must be a recognized IANA time zone");

import { ptiLocationEvidenceSchema, ptiReportContextSchema } from "./pti-policy-contract";

export const ptiSubmitSchema = z.object({
  clientMutationId: clientMutationIdSchema,
  templateId: z.string().min(1, "templateId is required"),
  type: z.enum(PTI_TYPES),
  truckId: z.string().min(1, "truckId is required").max(120),
  trailerId: optionalTrimmed(120),
  tripId: optionalTrimmed(120),
  odometer: optionalNumber(0, 2_000_000),
  startedAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "startedAt must be a valid timestamp"),
  completedAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "completedAt must be a valid timestamp"),
  /** Explicit shift-day override (YYYY-MM-DD) — optional; absent means derive
   *  from completedAt (see pti-day.ts#ptiShiftDate). `.optional()` MUST sit on
   *  the INNER schema, not wrap the whole preprocess: an outer `.optional()`
   *  only short-circuits on a literal `undefined` top-level input, but
   *  formData.get() returns `null` for an absent part — the preprocess step
   *  converts that null to undefined internally, so the schema that actually
   *  receives undefined must be the one declared optional. */
  shiftDate: z.preprocess(
    (v) => (v === "" || v === null ? undefined : v),
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      // The regex alone accepts month 13 / day 45; an Invalid Date from that
      // survives to Prisma serialization and 500s AFTER the signature already
      // hit R2 (review #328 F2). Reject non-calendar dates at the boundary.
      .refine(
        (v) => !Number.isNaN(Date.parse(`${v}T00:00:00.000Z`)),
        "shiftDate must be a real calendar date"
      )
      .optional()
  ),
  timeZone: ptiTimeZoneSchema,
  lat: optionalNumber(-90, 90),
  lng: optionalNumber(-180, 180),
  items: itemsFromForm,
  /** ADDITIVE (2026-09-09), both optional: an older client sends neither and
   *  its submission stays valid. */
  priorReview: optionalJsonFromForm(ptiPriorReviewSchema),
  zoneTimings: optionalJsonFromForm(z.array(ptiZoneTimingSchema).max(20)),
  reportContext: optionalJsonFromForm(ptiReportContextSchema),
  locationEvidence: optionalJsonFromForm(ptiLocationEvidenceSchema),
  clientSignedAt: z.preprocess((value) => value === null || value === "" ? undefined : value, z.string().datetime().optional()),
});

export type PtiSubmitFields = z.infer<typeof ptiSubmitSchema>;

/** Build the plain object ptiSubmitSchema expects from a multipart FormData
 *  (the `signature` file part is read/validated separately by the route). */
export function ptiSubmitFieldsFromForm(formData: FormData): Record<string, unknown> {
  return {
    clientMutationId: formData.get("clientMutationId"),
    templateId: formData.get("templateId"),
    type: formData.get("type"),
    truckId: formData.get("truckId"),
    trailerId: formData.get("trailerId"),
    tripId: formData.get("tripId"),
    odometer: formData.get("odometer"),
    startedAt: formData.get("startedAt"),
    completedAt: formData.get("completedAt"),
    shiftDate: formData.get("shiftDate"),
    timeZone: formData.get("timeZone"),
    lat: formData.get("lat"),
    lng: formData.get("lng"),
    items: formData.get("items"),
    priorReview: formData.get("priorReview"),
    zoneTimings: formData.get("zoneTimings"),
    reportContext: formData.get("reportContext"),
    locationEvidence: formData.get("locationEvidence"),
    clientSignedAt: formData.get("clientSignedAt"),
  };
}

export const ptiPhotoFieldsSchema = z
  .object({
    inspectionId: z.string().min(1, "inspectionId is required"),
    sectionKey: optionalTrimmed(60),
    itemKey: optionalTrimmed(60),
    clientMutationId: clientMutationIdSchema.optional(),
  })
  // Both-or-neither: a half-specified pair files evidence under a dangling
  // key (review #328 N3). Whole-inspection photos carry neither.
  .refine(
    (v) => (v.sectionKey == null) === (v.itemKey == null),
    "sectionKey and itemKey must be provided together"
  );

/** Validated + normalized checklist answer, ready to persist. `severity` is
 *  present only when result === "Fail" (never for Pass/NA — defect rows are
 *  never created for a non-Fail answer). */
export interface PtiValidatedItem {
  sectionKey: string;
  itemKey: string;
  result: PtiItemResultValue;
  note: string | null;
  severity: PtiDefectSeverity | null;
}

export type PtiItemsValidation =
  | { ok: true; items: PtiValidatedItem[] }
  | { ok: false; issues: string[] };

/**
 * Business-rule totality check against the REAL template the driver was
 * handed: every template item answered exactly once, no unknown
 * section/item keys, and every critical item marked Fail carries a
 * non-empty note. Pure + total — never throws on malformed input, always
 * returns a result.
 */
export function validatePtiItemsAgainstTemplate(
  sections: PtiChecklistSectionDef[],
  input: PtiItemInput[]
): PtiItemsValidation {
  const templateKeys = new Map<string, boolean>(); // "section:item" -> critical
  for (const section of sections) {
    for (const templateItem of section.items) {
      templateKeys.set(`${section.key}:${templateItem.key}`, templateItem.critical);
    }
  }

  const issues: string[] = [];
  const seen = new Set<string>();
  const items: PtiValidatedItem[] = [];

  for (const raw of input) {
    const key = `${raw.sectionKey}:${raw.itemKey}`;
    if (!templateKeys.has(key)) {
      issues.push(`Unknown checklist item: ${key}`);
      continue;
    }
    if (seen.has(key)) {
      issues.push(`Duplicate answer for checklist item: ${key}`);
      continue;
    }
    seen.add(key);

    const critical = templateKeys.get(key) === true;
    const note = raw.note?.trim() || null;
    if (raw.result === "Fail" && critical) {
      if (!note) {
        issues.push(`${key} is a critical item — a note is required when marked Fail`);
      }
      if (raw.severity !== "OutOfService") {
        issues.push(
          `${key} is safety-critical — OutOfService severity is required when marked Fail`
        );
      }
    }

    items.push({
      sectionKey: raw.sectionKey,
      itemKey: raw.itemKey,
      result: raw.result,
      note,
      severity:
        raw.result === "Fail"
          ? critical
            ? "OutOfService"
            : raw.severity ?? "NeedsRepair"
          : null,
    });
  }

  if (seen.size !== templateKeys.size) {
    for (const key of templateKeys.keys()) {
      if (!seen.has(key)) issues.push(`Missing answer for checklist item: ${key}`);
    }
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, items };
}
