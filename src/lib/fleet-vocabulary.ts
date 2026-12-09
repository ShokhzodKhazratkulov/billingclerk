/**
 * Fleet asset vocabulary + zod schemas (Trip Operations PR 1).
 *
 * ZERO-SERVER-IMPORT MODULE. It imports `zod` and nothing else. Client
 * components must be able to import these value sets to render selects and
 * validate forms, and defect class C-8 says a `"use client"` component that
 * transitively pulls in `db` / `with-org` / `qbo` / `pg` breaks `npm run build`
 * with "Can't resolve 'dns'" while tsc and vitest both stay green. Do not add a
 * server import to this file — put server logic in a sibling module instead.
 *
 * WHY NOT src/lib/validation.ts: that file is the house home for canonical value
 * sets, but it is 906 LOC and pinned at exactly 906 in scripts/check-loc.mjs
 * against MAX_LOC = 600. Appending a single line to it fails `npm run check:loc`
 * in CI. New vocabularies go in new modules.
 *
 * LOCKSTEP CONTRACT (the same one validation.ts states): every array here
 * MIRRORS a named DB CHECK constraint in
 * prisma/migrations/20260811160000_fleet_assets_foundation/migration.sql.
 * Keep both lists in lockstep with the migration — widening a vocabulary is a
 * DROP-then-re-ADD of the CHECK in a new migration, never an in-place edit here.
 * fleet-vocabulary.test.ts enforces this by parsing the migration file.
 */
import { z } from "zod";

/** Mirrors Truck_status_check. No 'Archived' member — `archivedAt` is the only tombstone. */
export const TRUCK_STATUSES = ["Active", "OutOfService"] as const;
export type TruckStatus = (typeof TRUCK_STATUSES)[number];

/** Mirrors Truck_ownershipType_check. Nullable on the column; absent means unknown. */
export const TRUCK_OWNERSHIP_TYPES = ["Owned", "Leased", "OwnerOperator"] as const;
export type TruckOwnershipType = (typeof TRUCK_OWNERSHIP_TYPES)[number];

/** Mirrors Trailer_status_check. Same no-'Archived' rule as Truck. */
export const TRAILER_STATUSES = ["Active", "OutOfService"] as const;
export type TrailerStatus = (typeof TRAILER_STATUSES)[number];

/**
 * Mirrors Trailer_trailerType_check. FORM FACTOR only — the open/enclosed axis
 * is the separate `enclosed` boolean, so "Enclosed" is deliberately NOT a member
 * here. The CarHauler/Hotshot split mirrors the CarHaulTruck/HotshotTruck split
 * src/lib/pti-templates.ts already makes.
 */
export const TRAILER_TYPES = ["CarHauler", "Hotshot", "Flatbed", "Other"] as const;
export type TrailerType = (typeof TRAILER_TYPES)[number];

/**
 * A unit number is the human handle for an asset ("101", "T-4"). Trimmed and
 * non-empty: the partial unique indexes key on it, and a whitespace-only value
 * would look distinct to Postgres while reading as blank in the UI.
 */
const unitNumberSchema = z.string().trim().min(1).max(32);

/**
 * VIN is optional and stored as observed. It is NOT normalized to 17 characters
 * here: the 2026-08-11 production census measured only 46% full-VIN coverage on
 * cargo vehicles, and an equipment VIN typed off a door jamb is no cleaner.
 * Uniqueness is enforced only among non-null, non-archived rows.
 */
const vinSchema = z.string().trim().min(1).max(32);

/** Model years, bounded so a typo'd 202 or 20255 is rejected at the edge. */
const yearSchema = z.number().int().min(1900).max(2100);

const plateSchema = z.string().trim().min(1).max(16);
const plateStateSchema = z.string().trim().length(2);
const nameSchema = z.string().trim().min(1).max(64);

export const truckCreateSchema = z.object({
  unitNumber: unitNumberSchema,
  vin: vinSchema.nullish(),
  year: yearSchema.nullish(),
  make: nameSchema.nullish(),
  model: nameSchema.nullish(),
  licensePlate: plateSchema.nullish(),
  plateState: plateStateSchema.nullish(),
  ownershipType: z.enum(TRUCK_OWNERSHIP_TYPES).nullish(),
  // Whole miles. Non-negative mirrors Truck_odometer_check.
  odometer: z.number().int().min(0).nullish(),
  status: z.enum(TRUCK_STATUSES).default("Active"),
});

export const truckUpdateSchema = truckCreateSchema.partial();

export const trailerCreateSchema = z.object({
  unitNumber: unitNumberSchema,
  vin: vinSchema.nullish(),
  year: yearSchema.nullish(),
  make: nameSchema.nullish(),
  model: nameSchema.nullish(),
  licensePlate: plateSchema.nullish(),
  plateState: plateStateSchema.nullish(),
  trailerType: z.enum(TRAILER_TYPES),
  /**
   * Whole vehicles, >= 1, mirroring Trailer_capacity_check. This is the input
   * the capacity engine depends on and it has no legacy source — the census
   * found zero Driver.trailerType and zero Driver.unitCount values in
   * production, so every value is owner-entered.
   */
  nominalVehicleCapacity: z.number().int().min(1).max(20),
  // Whole pounds. Mirrors Trailer_weight_check (> 0 when present).
  maxCargoWeightLbs: z.number().int().min(1).nullish(),
  enclosed: z.boolean().default(false),
  inoperableCapable: z.boolean().default(false),
  status: z.enum(TRAILER_STATUSES).default("Active"),
});

export const trailerUpdateSchema = trailerCreateSchema.partial();

export type TruckCreateInput = z.infer<typeof truckCreateSchema>;
export type TrailerCreateInput = z.infer<typeof trailerCreateSchema>;
