/**
 * Trip vocabulary + zod schemas (Trip Operations PR 2.1).
 *
 * ZERO-SERVER-IMPORT MODULE. It imports `zod` and nothing else. Client
 * components must be able to import these value sets to render selects and
 * validate forms, and defect class C-8 says a `"use client"` component that
 * transitively pulls in `db` / `withOrg` / `qbo` / the Postgres driver breaks `npm run build`
 * with "Can't resolve 'dns'" while tsc and vitest both stay green. Do not add a
 * server import to this file — put server logic in a sibling module instead.
 *
 * WHY NOT src/lib/validation.ts: that file is the house home for canonical value
 * sets, but it is 906 LOC and pinned at exactly 906 in scripts/check-loc.mjs
 * against MAX_LOC = 600. Appending a single line to it fails `npm run check:loc`
 * in CI. New vocabularies go in new modules — same rule fleet-vocabulary.ts
 * follows.
 *
 * LOCKSTEP CONTRACT: every array here MIRRORS a named DB CHECK constraint in
 * prisma/migrations/20260811210000_trip_spine/migration.sql. Keep both in
 * lockstep — widening a vocabulary is a DROP-then-re-ADD of the CHECK in a new
 * migration, never an in-place edit here. vocabulary.test.ts enforces this by
 * parsing the migration file and deep-equalling each CHECK's literal set against
 * the `as const` array below.
 */
import { z } from "zod";

/**
 * Mirrors Trip_status_check. The lifecycle is Planning → Ready → Released →
 * InProgress → AllDelivered → Completed. Cancellation is intentionally
 * pre-execution only: removing active memberships after pickup or delivery
 * would strand freight without a valid Trip or Direct execution path.
 *
 * `driverAcknowledgedAt` is a MILESTONE, not a status: acknowledgement does not
 * move the trip, it timestamps the driver having seen it. Modelling it as a
 * status would double the state space for no transition anyone can act on.
 *
 * `Completed` is the OFFICE close, and it — not AllDelivered — is the settlement
 * period predicate (§12.1). AllDelivered means the freight is down; Completed
 * means the office agrees the run is finished and payable.
 */
export const TRIP_STATUSES = [
  "Planning",
  "Ready",
  "Released",
  "InProgress",
  "AllDelivered",
  "Completed",
  "Cancelled",
] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

/** Trips that can still represent a driver's current equipment assignment.
 * Derived from the canonical lifecycle set so PTI and dispatch cannot drift
 * when a terminal status is added or renamed. */
export const ACTIVE_TRIP_STATUSES = TRIP_STATUSES.filter(
  (status) => status !== "Completed" && status !== "Cancelled"
);

/**
 * Mirrors TripStop_status_check. `Skipped` and `Cancelled` are distinct on
 * purpose: Skipped is an execution outcome the driver reports from the road,
 * Cancelled is an office decision made before or instead of execution. Both
 * retain their sequence slot as history — see the two-phase reorder ruling in
 * the migration header.
 */
export const TRIP_STOP_STATUSES = [
  "Planned",
  "EnRoute",
  "Arrived",
  "Working",
  "Departed",
  "Skipped",
  "Cancelled",
] as const;
export type TripStopStatus = (typeof TRIP_STOP_STATUSES)[number];

/**
 * Mirrors VehicleMovement_status_check.
 *
 * This is a DERIVED DISPLAY value. `VehicleMovement.removedAt` is THE tombstone
 * and the only one; the `Removed` member here exists so a removed row still
 * renders with a label, NOT as an independent signal. Two independent tombstones
 * drift apart and the partial unique index then guards the wrong one — the exact
 * C-1 shape this repo has already hit twice (Settlement void-reissue, Gmail
 * revoked connection). Never branch on `status === "Removed"`; branch on
 * `removedAt != null`.
 *
 * `Transferred` is deliberately NOT a member at v1: mid-trip handoff is out of
 * scope (census §3 — 95% of loads deliver the day they are picked up).
 */
export const MOVEMENT_STATUSES = [
  "Planned",
  "ReadyForPickup",
  "PickedUp",
  "OnDeck",
  "DeliveryException",
  "Delivered",
  "Removed",
] as const;
export type MovementStatus = (typeof MOVEMENT_STATUSES)[number];

/**
 * Mirrors TripCompensation_status_check. Same Draft/Confirmed/Voided shape the
 * settlement ledger already uses, so the two money surfaces read alike.
 */
export const COMPENSATION_STATUSES = ["Draft", "Confirmed", "Voided"] as const;
export type CompensationStatus = (typeof COMPENSATION_STATUSES)[number];

/**
 * Mirrors DriverCompensationPolicy_basis_check.
 *
 * `PercentGross` carries the driver's share in BASIS POINTS (0-10000), never a
 * new floating-point percentage. Note the polarity trap: `percentBps` is the
 * DRIVER'S share while the legacy `Driver.marginPercent` is the COMPANY'S keep
 * as a Float 0-100. They are opposites. Convert only through the named converter
 * beside `companyCutToDriverPay` in src/lib/margin.ts — never an inline bps/100.
 */
export const COMPENSATION_BASES = [
  "PercentGross",
  "FlatPerTrip",
  "FlatPerLoad",
  "PerVehicle",
  "PerMile",
  "PerStop",
  "Hybrid",
  "Manual",
] as const;
export type CompensationBasis = (typeof COMPENSATION_BASES)[number];

/**
 * Mirrors DriverCompensationPolicy_scope_check. A policy scoped to `Trip` wins
 * for trip-executed loads; `Driver.marginPercent` continues to govern `Direct`
 * loads. The two are NEVER mixed inside one computation.
 */
export const EXECUTION_SCOPES = ["Trip", "Direct"] as const;
export type ExecutionScope = (typeof EXECUTION_SCOPES)[number];

// ─── zod schemas ─────────────────────────────────────────────────────────────

export const tripStatusSchema = z.enum(TRIP_STATUSES);
export const tripStopStatusSchema = z.enum(TRIP_STOP_STATUSES);
export const movementStatusSchema = z.enum(MOVEMENT_STATUSES);
export const compensationStatusSchema = z.enum(COMPENSATION_STATUSES);
export const compensationBasisSchema = z.enum(COMPENSATION_BASES);
export const executionScopeSchema = z.enum(EXECUTION_SCOPES);

/**
 * A trip's human handle, allocated by the AppConfig ON-CONFLICT counter under
 * key `trip_seq:{orgId}`. Gaps are TOLERATED (a cancelled trip burns its
 * number), matching the rationale invoice.ts already states for invoice numbers.
 */
export const tripNumberSchema = z.string().trim().min(1).max(32);

/**
 * Optional operator-supplied trip name ("Monday Detroit run"). Trimmed so a
 * whitespace-only value stores as absent rather than as a blank that renders as
 * an empty heading.
 */
export const tripNameSchema = z
  .string()
  .trim()
  .max(120)
  .transform((v) => (v.length === 0 ? null : v))
  .nullable();

/**
 * A stop's position in the run. Positive integer, ordered BY sequence.
 * Contiguity is deliberately NOT enforced: a Cancelled or Skipped stop keeps its
 * slot as history, and the two-phase reorder can renumber freely.
 */
export const tripStopSequenceSchema = z.number().int().positive();

/**
 * Driver share in basis points. The upper bound is 10000 (= 100%), enforced here
 * and again by DriverCompensationPolicy_percent_check so a direct DB write
 * cannot bypass the API.
 */
export const percentBpsSchema = z.number().int().min(0).max(10_000);
