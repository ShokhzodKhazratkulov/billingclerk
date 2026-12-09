import { z } from "zod";
import { truckCreateSchema, trailerCreateSchema } from "./fleet-vocabulary";

/**
 * The wire schema for POST /api/fleet — one discriminated union so a single
 * endpoint can mint either asset kind (Trip Operations PR 1.2).
 *
 * ZERO-SERVER-IMPORT. It pulls only `zod` and `fleet-vocabulary`, which is
 * itself zero-server-import. The inline-create FORM validates against this
 * exact object, so the client cannot drift from what the route accepts — and a
 * `"use client"` component importing it will not drag `db` into the bundle
 * (C-8).
 *
 * A discriminated union rather than two endpoints because the selector offers
 * one "add equipment" affordance, and because `kind` makes the required-field
 * difference explicit: a trailer MUST carry `nominalVehicleCapacity` (plan item
 * P-1, and NOT NULL in the column), a truck has no such field. Two loose
 * optional schemas would let a caller post a trailer with no capacity and be
 * refused by Postgres instead of by validation.
 */
export const fleetCreateSchema = z.discriminatedUnion("kind", [
  truckCreateSchema.extend({ kind: z.literal("truck") }),
  trailerCreateSchema.extend({ kind: z.literal("trailer") }),
]);

export type FleetCreateInput = z.infer<typeof fleetCreateSchema>;
