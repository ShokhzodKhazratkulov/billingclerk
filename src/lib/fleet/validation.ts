/**
 * The wire boundary for the /fleet workspace (FLT-9, Wave D). Every schema is
 * `.strict()`: an unknown key is a 400, never a silently dropped write (zod
 * v4 STRIPS unknown keys by default — the C-31 proxy where the client
 * believes it wrote something). `archivedAt` is therefore an UNKNOWN key on
 * both patch schemas and 400s by construction: the tombstone is written only
 * by the dedicated archive route (C-2).
 *
 * Field rules are NOT re-declared here — the patch schemas are the create
 * schemas from fleet-vocabulary.ts (each field mirrors a named DB CHECK),
 * made partial, so the edit form cannot drift from what POST /api/fleet
 * accepts.
 *
 * ZERO-SERVER-IMPORT (C-8): zod + fleet-vocabulary only. The edit dialog
 * imports this module; routes import `parseOr400` from @/lib/validation.
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { MAX_PERIOD_DAYS, periodDays } from "./economics-derive";
import { TRAILER_STATUSES, TRUCK_STATUSES, trailerCreateSchema, truckCreateSchema } from "@/lib/fleet-vocabulary";

/** The URL segment: /api/fleet/[kind]/[id] and /fleet/[kind]/[id]. */
export const FLEET_UNIT_KINDS = ["truck", "trailer"] as const;
export type FleetUnitKind = (typeof FLEET_UNIT_KINDS)[number];
export function isFleetUnitKind(value: string): value is FleetUnitKind {
  return (FLEET_UNIT_KINDS as readonly string[]).includes(value);
}

const nothingToUpdate = (v: object) => Object.keys(v).length > 0;

/** `status` loses its create-time `.default("Active")`: on a patch, an absent
 *  status means "leave it alone", never "reset to Active". */
export const truckPatchSchema = truckCreateSchema
  .omit({ status: true })
  .partial()
  .extend({ status: z.enum(TRUCK_STATUSES).optional() })
  .strict()
  .refine(nothingToUpdate, { message: "Nothing to update" });

export const trailerPatchSchema = trailerCreateSchema
  .omit({ status: true, enclosed: true, inoperableCapable: true })
  .partial()
  .extend({
    status: z.enum(TRAILER_STATUSES).optional(),
    enclosed: z.boolean().optional(),
    inoperableCapable: z.boolean().optional(),
  })
  .strict()
  .refine(nothingToUpdate, { message: "Nothing to update" });

export type TruckPatchInput = z.infer<typeof truckPatchSchema>;
export type TrailerPatchInput = z.infer<typeof trailerPatchSchema>;
export type FleetUnitPatchInput =
  | { kind: "truck"; patch: TruckPatchInput }
  | { kind: "trailer"; patch: TrailerPatchInput };

export function unitPatchSchemaFor(kind: FleetUnitKind) {
  return kind === "truck" ? truckPatchSchema : trailerPatchSchema;
}

/** PATCH /api/fleet/[kind]/[id]/archive — `{ archived: true }` retires,
 *  `{ archived: false }` restores. The roadside archive shape. */
export const unitArchiveSchema = z.object({ archived: z.boolean() }).strict();

/** GET /api/fleet/units?includeArchived=1 */
export const fleetUnitsQuerySchema = z
  .object({ includeArchived: z.enum(["1", "0"]).optional().transform((v) => v === "1") })
  .strict();

/** GET /api/fleet/[kind]/[id]/inspections?days=90 — a bounded look-back so
 *  a unit with years of DVIRs never returns an unbounded list. */
export const unitInspectionsQuerySchema = z
  .object({ days: z.coerce.number().int().min(1).max(365).default(90) })
  .strict();

/** GET /api/fleet/economics and /[kind]/[id]/economics — an inclusive UTC
 *  day range, at most MAX_PERIOD_DAYS wide (economics-derive.ts). */
export const economicsQuerySchema = z
  .object({
    from: z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "from must be YYYY-MM-DD" }),
    to: z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "to must be YYYY-MM-DD" }),
  })
  .strict()
  .refine((v) => v.from <= v.to, { message: "from must not be after to" })
  .refine((v) => periodDays(v) <= MAX_PERIOD_DAYS, { message: `The window may span at most ${MAX_PERIOD_DAYS} days` });
export type EconomicsQuery = z.infer<typeof economicsQuerySchema>;
