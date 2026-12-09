/**
 * The wire boundary for work orders (FLT-2′, zod). Every schema is
 * `.strict()`: an unknown key is a 400, never a silently dropped write. The
 * server-derived total, the status, the number, the stamps (completedOn /
 * voidedAt / voidReason) and the creator snapshot are therefore UNKNOWN keys
 * on the header schemas and 400 by construction (C-2); status moves only
 * through the status action schema. Day fields are VALIDATED here and
 * CONVERTED in write.ts through parseDateDayStrict (one site).
 *
 * ZERO-SERVER-IMPORT (C-8): zod, ./vocabulary, ./service-catalog and
 * @/lib/date-utils only. Routes import parseOr400 from @/lib/validation.
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { isServiceKey } from "./service-catalog";
import {
  MAX_ENGINE_HOURS, MAX_ODOMETER_MILES, MAX_QUANTITY_HUNDREDTHS, MAX_UNIT_CENTS,
  WORK_ORDER_ACTIONS, WORK_ORDER_LINE_KINDS, WORK_ORDER_STATUSES, WORK_ORDER_TEXT_LIMITS,
} from "./vocabulary";

const id = z.string().min(1).max(100);
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v ?? null));
const dayString = z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "Use YYYY-MM-DD" });
const odometer = z.number().int().min(0).max(MAX_ODOMETER_MILES).nullable().optional();
const engineHours = z.number().int().min(0).max(MAX_ENGINE_HOURS).nullable().optional();
/** Integer cents on the wire; a dollar string is a 400 (C-5). */
const cents = z.number().int().min(0).max(MAX_UNIT_CENTS);
const quantity = z.number().int().min(1).max(MAX_QUANTITY_HUNDREDTHS);
const serviceKey = z.string().max(60).refine(isServiceKey, { message: "Unknown service" }).nullable().optional();

export const workOrderLineCreateSchema = z.object({
  kind: z.enum(WORK_ORDER_LINE_KINDS),
  serviceKey,
  description: text(WORK_ORDER_TEXT_LIMITS.lineDescription),
  /** HUNDREDTHS: 1.50 hours → 150. */
  quantityHundredths: quantity.default(100),
  unitCents: cents.default(0),
}).strict();
export const workOrderLineUpdateSchema = z.object({
  kind: z.enum(WORK_ORDER_LINE_KINDS),
  serviceKey,
  description: text(WORK_ORDER_TEXT_LIMITS.lineDescription),
  quantityHundredths: quantity,
  unitCents: cents,
}).partial().strict().refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

const headerShape = {
  openedOn: dayString,
  summary: text(WORK_ORDER_TEXT_LIMITS.summary),
  odometerAtOpen: odometer,
  engineHoursAtOpen: engineHours,
  vendorName: optionalText(WORK_ORDER_TEXT_LIMITS.vendorName),
  vendorInvoiceNumber: optionalText(WORK_ORDER_TEXT_LIMITS.vendorInvoiceNumber),
  notes: optionalText(WORK_ORDER_TEXT_LIMITS.notes),
};

export const MAX_INITIAL_LINES = 50;
export const MAX_LINES_PER_ORDER = 200;

/** .strict(): status, number, totalCents, completedOn, voidedAt, voidReason,
 *  odometerAtClose, createdByEmail are UNKNOWN keys here and 400. Exactly one
 *  of truckId / trailerId (WorkOrder_unit_check is the DB backstop). */
export const workOrderCreateSchema = z.object({
  ...headerShape,
  truckId: id.nullable().optional(),
  trailerId: id.nullable().optional(),
  lines: z.array(workOrderLineCreateSchema).max(MAX_INITIAL_LINES).optional(),
  /** DVIR defects to hand to this order at creation (each must be open and
   *  filed against the same unit — the writer checks, C-2). */
  defectIds: z.array(id).max(50).optional(),
}).strict().refine((v) => Boolean(v.truckId) !== Boolean(v.trailerId), {
  message: "A work order is for exactly one unit — a truck or a trailer",
  path: ["truckId"],
});

export const workOrderUpdateSchema = z.object(headerShape).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

/** POST …/status — `complete` may carry the closing readings and a day;
 *  `void` requires a reason. `start` / `reopen` carry nothing. */
export const workOrderStatusSchema = z.object({
  action: z.enum(WORK_ORDER_ACTIONS),
  completedOn: dayString.optional(),
  odometerAtClose: odometer,
  engineHoursAtClose: engineHours,
  voidReason: optionalText(WORK_ORDER_TEXT_LIMITS.voidReason),
}).strict()
  .refine((v) => v.action !== "void" || Boolean(v.voidReason), { message: "A void needs a reason", path: ["voidReason"] })
  .refine((v) => v.action === "complete" || (v.completedOn === undefined && v.odometerAtClose == null && v.engineHoursAtClose == null), {
    message: "Closing readings belong to `complete`", path: ["action"],
  })
  .refine((v) => v.action === "void" || !v.voidReason, { message: "A reason belongs to `void`", path: ["voidReason"] });

export const workOrderDefectLinkSchema = z.object({ defectId: id }).strict();

export const workOrderListQuerySchema = z.object({
  status: z.enum(WORK_ORDER_STATUSES).optional(),
  truckId: id.optional(),
  trailerId: id.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
  includeVoided: z.enum(["1", "0"]).optional().transform((v) => v === "1"),
  take: z.coerce.number().int().min(1).max(200).default(100),
  cursor: id.optional(),
}).strict();

export const unitCostsQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(36).default(12),
}).strict();

export type WorkOrderLineCreateInput = z.infer<typeof workOrderLineCreateSchema>;
export type WorkOrderLineUpdateInput = z.infer<typeof workOrderLineUpdateSchema>;
export type WorkOrderCreateInput = z.infer<typeof workOrderCreateSchema>;
export type WorkOrderUpdateInput = z.infer<typeof workOrderUpdateSchema>;
export type WorkOrderStatusInput = z.infer<typeof workOrderStatusSchema>;
/** What a caller SENDS (before the optionalText transform fills nulls) — the hook's mutation variables. */
export type WorkOrderStatusBody = z.input<typeof workOrderStatusSchema>;
export type WorkOrderListQuery = z.infer<typeof workOrderListQuerySchema>;
