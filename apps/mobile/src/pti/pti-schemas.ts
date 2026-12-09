import { z } from 'zod';
import { ptiPolicySchema } from '@billingclerk/shared/pti-policy-contract';

/**
 * Response parsing for the PTI mobile API. Kept in this module (not
 * `lib/schemas.ts`) per the build brief: PTI parsing stays local to the
 * feature it belongs to. Every schema uses plain `z.object`, which strips
 * unknown keys by default — that is deliberate: the server may add fields
 * this app does not yet know about without breaking the parse.
 */

const nullableString = z.string().nullable();

export const ptiResultSchema = z.enum(['Pass', 'Fail', 'NA']);
export const ptiSeveritySchema = z.enum(['Minor', 'NeedsRepair', 'OutOfService']);
export const ptiTypeSchema = z.enum(['PreTrip', 'PostTrip']);

/** v2 template content (2026-09-09). EVERY new field is `.optional()`: a
 * server that predates the redesign still sends v1 sections, and a v1
 * template row stored in an org's database never grows these keys. */
export const ptiItemConditionalSchema = z.enum(['loaded', 'trailer', 'screwDeck']);

export const ptiTemplateItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  critical: z.boolean(),
  /** One line of "what to look for" under the label. */
  help: z.string().optional(),
  /** Which 49 CFR 392.7 / 396.11(a)(1) part this item covers. */
  federalPart: z.string().optional(),
  /** When set, the zone offers "Not applicable" for this item's condition. */
  conditional: ptiItemConditionalSchema.optional(),
});

export const ptiTemplateSectionSchema = z.object({
  key: z.string(),
  label: z.string(),
  items: z.array(ptiTemplateItemSchema),
  /** 1-based position in the driver's physical walk. */
  walkOrder: z.number().int().optional(),
});

export const ptiTemplateSchema = z.object({
  id: z.string(),
  equipmentType: z.string(),
  name: z.string(),
  /** Per-org sequence number — NOT the content generation. */
  version: z.number().int(),
  /** Which generation of the frozen content this row carries: 1 = the 49-item
   * checklist, 2 = the 19-item / 5-zone walk. The renderer branches on THIS,
   * never on `version`. Absent from a server that predates the redesign, so a
   * missing value means generation 1. */
  contentVersion: z.number().int().optional(),
  sections: z.array(ptiTemplateSectionSchema),
});

/** WHY equipmentOptions came back empty. Optional: an older server omits
 * the field entirely, and that MUST parse as the pre-existing generic
 * (no reason known) state — never fail the parse or default to a specific
 * reason the server didn't actually send. */
export const ptiEquipmentEmptyReasonSchema = z.enum([
  'no_truck_linked',
  'no_active_job',
  /** The linked rig is grounded until the carrier certifies a repair — the
   * shop, not dispatch, is the fix (C-26 dead-end guard). */
  'unit_out_of_service',
]);

export const ptiPriorDefectSchema = z.object({
  id: z.string(),
  sectionKey: z.string(),
  itemKey: z.string(),
  label: z.string(),
  severity: ptiSeveritySchema,
  status: z.enum(['Open', 'Repaired', 'DeferredSafe']),
  note: nullableString,
  resolvedAt: nullableString,
  resolutionNote: nullableString,
  /** Does TODAY's template still carry this section/item? A v1 defect
   * reviewed under v2 has no row in today's walk, so the gate offers "Still
   * present" as a plain acknowledgement instead of pre-filling a Fail — and
   * the server does not demand one. Absent from an older server; treat a
   * missing value as `true`. */
  onTodaysChecklist: z.boolean().optional(),
});

/** The previous report on this rig, already filtered per 49 CFR 396.13(c)
 * server-side. Optional AND nullable on the wire: an older server omits the
 * field entirely, and a rig with no history sends null. */
export const ptiLastInspectionSchema = z.object({
  id: z.string(),
  type: ptiTypeSchema,
  shiftDate: z.string(),
  completedAt: z.string(),
  driverName: z.string(),
  safeToOperate: z.boolean(),
  defects: z.array(ptiPriorDefectSchema),
});

export const ptiEquipmentOptionSchema = z.object({
  routine: z.object({ occurrenceKey: z.string(), periodStart: z.string(), periodEnd: z.string(), required: z.boolean(), inspectionId: nullableString, completedAt: nullableString, locationRequired: z.boolean() }).optional(),
  id: z.string(),
  truckId: z.string(),
  truckUnitNumber: z.string(),
  trailerId: nullableString,
  trailerUnitNumber: nullableString,
  tripId: nullableString,
  equipmentType: z.enum(['CarHaulTruck', 'HotshotTruck']),
  templateId: z.string(),
  label: z.string(),
  lastInspection: ptiLastInspectionSchema.nullable().optional(),
  /** 396.13(b): server-derived, true only when the last report listed defects
   * that still apply to today's combination. Absent from an older server. */
  reviewRequired: z.boolean().optional(),
});

export const ptiTodayResponseSchema = z.object({
  ok: z.literal(true),
  shiftDate: z.string(),
  today: z.object({
    preTrip: z.object({ completed: z.boolean(), inspectionId: nullableString }),
    postTrip: z.object({ completed: z.boolean(), inspectionId: nullableString }),
  }),
  streak: z.number().int().nonnegative(),
  requireDefectPhoto: z.boolean().optional(),
  policy: ptiPolicySchema.optional(),
  operationTasks: z.array(z.object({ purpose: z.enum(['beforeLoading', 'afterUnloading']), operation: z.object({ kind: z.enum(['load', 'tripStop']), id: z.string() }), equipmentId: nullableString, tripId: z.string().optional(), label: z.string(), inspectionId: nullableString, locationRequired: z.boolean(), required: z.boolean(), officeExceptionRequired: z.boolean().optional() })).optional(),
  equipmentOptions: z.array(ptiEquipmentOptionSchema),
  equipmentEmptyReason: ptiEquipmentEmptyReasonSchema.optional(),
  templates: z.array(ptiTemplateSchema),
  template: ptiTemplateSchema,
});

export const ptiSubmitResponseSchema = z.object({
  ok: z.literal(true),
  replayed: z.boolean(),
  inspection: z.object({ id: z.string() }),
});

export const ptiPhotoResponseSchema = z.object({
  photo: z.object({
    id: z.string(),
    sectionKey: nullableString,
    itemKey: nullableString,
  }),
  replayed: z.boolean().optional(),
});

export const ptiHistoryRowSchema = z.object({
  archivedAt: nullableString.optional(),
  completedAt: z.string().optional(),
  receivedAt: z.string().optional(),
  locationStatus: nullableString.optional(),
  timeZone: nullableString.optional(),
  id: z.string(),
  type: ptiTypeSchema,
  truckId: nullableString,
  trailerId: nullableString,
  tripId: nullableString,
  truckLabelSnapshot: nullableString,
  trailerLabelSnapshot: nullableString,
  equipmentLabel: nullableString,
  shiftDate: z.string(),
  defectCount: z.number().int().nonnegative(),
  flaggedQuick: z.boolean(),
  hasDefects: z.boolean(),
  safeToOperate: z.boolean(),
  durationSec: z.number().int().nonnegative().nullable(),
});

export const ptiHistoryResponseSchema = z.object({
  ok: z.literal(true),
  inspections: z.array(ptiHistoryRowSchema),
  truncated: z.boolean(),
});

export type PtiTodayResponse = z.infer<typeof ptiTodayResponseSchema>;
export type PtiEquipmentOption = z.infer<typeof ptiEquipmentOptionSchema>;
export type PtiEquipmentEmptyReason = z.infer<typeof ptiEquipmentEmptyReasonSchema>;
export type PtiSubmitResponse = z.infer<typeof ptiSubmitResponseSchema>;
export type PtiPhotoResponse = z.infer<typeof ptiPhotoResponseSchema>;
export type PtiHistoryResponse = z.infer<typeof ptiHistoryResponseSchema>;
export type PtiHistoryRow = z.infer<typeof ptiHistoryRowSchema>;
