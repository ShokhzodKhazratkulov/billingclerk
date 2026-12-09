/**
 * The wire boundary for the roadside register (zod). Every schema is
 * `.strict()`: an unknown key is a 400, never a silently dropped write
 * (ARCH-SPEC-tree2 §0.1 — zod v4 STRIPS unknown keys by default, which is
 * exactly the C-31 proxy: the client believes it wrote something). The
 * server-derived rollup (outOfService, totalFineCents), the status, the
 * certification stamp, the storage pointer and the tombstone are therefore
 * UNKNOWN keys on every inspection schema and 400 by construction (C-2).
 *
 * Day fields are VALIDATED here (dayString) and CONVERTED in write.ts /
 * read.ts through parseDateDayStrict — one conversion site (F10).
 *
 * ZERO-SERVER-IMPORT (C-8): zod, ./vocabulary and @/lib/date-utils only. The
 * form resolvers import this module; routes import `parseOr400` from
 * @/lib/validation (which pulls next/server) — never this file (F13).
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import {
  INSPECTION_TIME_RE, MAX_FINE_CENTS, ROADSIDE_LEVELS, ROADSIDE_STATUSES, ROADSIDE_STATUS_ACTIONS,
  ROADSIDE_TEXT_LIMITS, ROADSIDE_UNIT_TYPES, levelRequiresDriver,
} from "./vocabulary";

const id = z.string().min(1).max(100);
const optionalId = id.nullable().optional();
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional()
  .transform((v) => (v === "" ? null : v ?? null));
/** Day-grain: "YYYY-MM-DD" only; parseDateDayStrict refuses anything else (date-utils.ts:91). */
const dayString = z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "Use YYYY-MM-DD" });
/** Integer cents on the wire (settlement-validation.ts:64 shape). A dollar string is a 400 (C-5). */
const cents = z.number().int().min(0).max(MAX_FINE_CENTS);
const level = z.number().int().refine((v) => (ROADSIDE_LEVELS as readonly number[]).includes(v), { message: "Level must be 1–8" });

const headerShape = {
  reportNumber: text(ROADSIDE_TEXT_LIMITS.reportNumber),
  inspectionDate: dayString,
  inspectionTime: z.string().regex(INSPECTION_TIME_RE, "Use HH:MM (24h)").nullable().optional(),
  level,
  state: optionalText(ROADSIDE_TEXT_LIMITS.state),
  city: optionalText(ROADSIDE_TEXT_LIMITS.city),
  locationNote: optionalText(ROADSIDE_TEXT_LIMITS.locationNote),
  driverId: optionalId,
  coDriverId: optionalId,
  truckId: optionalId,
  trailerId: optionalId,
  tripId: optionalId,
  loadId: optionalId,
};

/** .strict(): outOfService, totalFineCents, status, correctedAt, certifiedByEmail,
 *  certificationNote, reportFileKey, reportFilename, archivedAt are UNKNOWN keys here
 *  and 400 (§0.1 — refused, never silently dropped). */
export const roadsideInspectionCreateSchema = z.object(headerShape).strict()
  .refine((v) => !levelRequiresDriver(v.level) || Boolean(v.driverId), { message: "A driver is required unless the inspection is Level 5 (vehicle-only)", path: ["driverId"] })
  .refine((v) => !v.coDriverId || v.coDriverId !== v.driverId, { message: "Co-driver must differ from the driver", path: ["coDriverId"] });

export const roadsideInspectionUpdateSchema = z.object(headerShape).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

export const roadsideArchiveSchema = z.object({ archived: z.boolean() }).strict();

const violationShape = {
  section: text(ROADSIDE_TEXT_LIMITS.section),
  code: optionalText(ROADSIDE_TEXT_LIMITS.code),
  description: text(ROADSIDE_TEXT_LIMITS.description),
  outOfService: z.boolean(),
  unitType: z.enum(ROADSIDE_UNIT_TYPES),
  fineCents: cents,
  correctedAt: dayString.nullable().optional(),
  correctionNote: optionalText(ROADSIDE_TEXT_LIMITS.correctionNote),
};
const correctionRule = (v: { correctedAt?: string | null; correctionNote?: string | null }) =>
  !v.correctionNote || Boolean(v.correctedAt);

export const roadsideViolationCreateSchema = z.object(violationShape).strict()
  .refine(correctionRule, { message: "A correction note needs a correction date", path: ["correctedAt"] });
export const roadsideViolationUpdateSchema = z.object(violationShape).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

export const roadsideCertifySchema = z.object({
  certificationNote: optionalText(ROADSIDE_TEXT_LIMITS.certificationNote),
}).strict();

export const roadsideStatusActionSchema = z.object({
  action: z.enum(ROADSIDE_STATUS_ACTIONS), // certify has its own route + body
}).strict();

export const roadsideListQuerySchema = z.object({
  status: z.enum(ROADSIDE_STATUSES).optional(),
  driverId: id.optional(),
  truckId: id.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
  includeArchived: z.enum(["0", "1"]).default("0").transform((v) => v === "1"),
  cursor: id.optional(),
  take: z.coerce.number().int().min(1).max(100).default(50),
}).strict().refine((v) => !v.from || !v.to || v.from <= v.to, { message: "from must be <= to", path: ["to"] });

export type RoadsideInspectionCreateInput = z.infer<typeof roadsideInspectionCreateSchema>;
export type RoadsideInspectionUpdateInput = z.infer<typeof roadsideInspectionUpdateSchema>;
export type RoadsideViolationCreateInput = z.infer<typeof roadsideViolationCreateSchema>;
export type RoadsideViolationUpdateInput = z.infer<typeof roadsideViolationUpdateSchema>;
export type RoadsideListQuery = z.infer<typeof roadsideListQuerySchema>;
