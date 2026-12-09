/**
 * Patch shaping for PUT /api/loads — the transform that turns a validated
 * request body into the object handed to `tx.load.update`.
 *
 * Extracted from src/app/api/loads/route.ts for two reasons. The mechanical one
 * is the LOC ratchet: the route sits at exactly the 600-line ceiling and is not
 * allowlisted, so it may not gain a line. The real one is testability — the
 * route's own suite needs a database, so these rules had no unit coverage while
 * they lived inline, and the clear-sentinel rule below is precisely the kind of
 * silent no-op that a green integration suite still misses.
 *
 * PURE. No Prisma, no server imports, no I/O.
 */

/**
 * Relation-FK columns a caller CLEARS by sending the empty string.
 *
 * Why "" and not null: `buildCleanUpdateData` drops every null before the write
 * (see below), because an absent key and an explicit null are indistinguishable
 * after `Object.entries` — and the PUT's body is a partial patch where "absent"
 * has to mean "leave it alone". A JSON null therefore cannot express "unassign";
 * it is silently swallowed and the API answers 200 while the row keeps its old
 * value. "" is the sentinel that survives the filter as INTENT, recorded in the
 * returned flags and re-injected as a real null after the filter has run.
 *
 * Writing "" straight through would not work either: these are FK columns, so
 * Postgres would raise 23503 (no Driver has id ""), and "" is also
 * falsy, so every downstream `updateData.driverId || currentLoad.driverId`
 * fallback would quietly keep the OLD value.
 *
 * driverId uses this contract for drag-to-Unassigned. Equipment is intentionally
 * absent: load schemas reject truckId/trailerId because those links belong to
 * the Driver profile.
 */
export const CLEARABLE_FK_KEYS = ["driverId"] as const;
export type ClearableFkKey = (typeof CLEARABLE_FK_KEYS)[number];
export type FkClearFlags = Record<ClearableFkKey, boolean>;

/** The subset of the PUT body this module reads. Structural, so the route's
 *  zod-inferred `updateData` satisfies it without a cast. */
export interface ClearableFkPatch {
  driverId?: string | null;
}

/**
 * Canonicalize "" → null ONCE, and report which keys the caller asked to clear.
 *
 * MUTATES `patch` on purpose: every downstream consumer in the route (the
 * settlement re-derivation, the driver-change detection, the null-drop filter)
 * must see the same canonical value, and threading a second copy through them
 * is how the two would drift.
 */
export function normalizeFkClears(patch: ClearableFkPatch): FkClearFlags {
  const flags: FkClearFlags = { driverId: false };
  if (patch.driverId === "") {
    flags.driverId = true;
    patch.driverId = null;
  }
  return flags;
}

/** Date columns that arrive as YYYY-MM-DD strings and must reach Prisma as Dates. */
const DATE_KEYS = ["promisedDeliveryDate", "pickupDate", "deliveryDate"] as const;

/** Nullable scalar columns where a present JSON null means "clear this value". */
const CLEARABLE_NULL_KEYS = [
  "collectionAmountCents", "collectionPayer", "collectionInstrument",
  "driverAssigned",
  "vehicleInfo",
  "vin",
  "carrierName",
  "carrierMC",
  "deliveryDate",
  "promisedDeliveryDate",
  "distanceMiles",
  "loadNumber",
  "originAddress",
  "destinationAddress",
  "paymentTerms",
  "pickupDate",
  "specialInstructions",
  "additionalNotes",
] as const;

/**
 * The object written to the Load row: nulls dropped, explicit clears re-injected,
 * miles provenance stamped, date strings coerced.
 *
 * Behaviour is unchanged from the inline block this replaces — the order of the
 * four steps is load-bearing and preserved exactly:
 *
 *  1. drop nulls   — required columns and relation ids never accept an
 *                    accidental null from a partial patch.
 *  2. re-inject    — explicit FK sentinels and present nullable scalar keys
 *                    survive as intentional clears. Object ownership, not the
 *                    value alone, distinguishes "absent" from "clear".
 *  3. miles        — a miles edit through this route is a human typing in the
 *                    drawer, so stamp provenance "manual"; that is what stops the
 *                    lane calculator from later overwriting it (backfillLoadMiles
 *                    only fills a NULL distanceMiles) and what lets the UI avoid
 *                    labelling a hand-entered number as an estimate.
 *  4. dates        — the columns are DateTime; an unparseable value is DROPPED
 *                    rather than written as Invalid Date. pickupDate can no
 *                    longer arrive unparseable (dateStringOrEmpty plus the
 *                    route's early 400 both reject it first — lost-load fix
 *                    #31579-66768); promisedDeliveryDate/deliveryDate keep the
 *                    original skip-on-unparseable behaviour.
 */
export function buildCleanUpdateData(
  updateData: Record<string, unknown>,
  cleared: FkClearFlags
): Record<string, unknown> {
  const clean: Record<string, unknown> = Object.fromEntries(
    Object.entries(updateData).filter(([, v]) => v != null)
  );

  for (const key of CLEARABLE_FK_KEYS) {
    if (cleared[key]) clean[key] = null;
  }

  for (const key of CLEARABLE_NULL_KEYS) {
    if (Object.prototype.hasOwnProperty.call(updateData, key) && updateData[key] === null) {
      clean[key] = null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(clean, "distanceMiles")) {
    clean.milesSource = clean.distanceMiles == null ? null : "manual";
    clean.milesCalculatedAt = null;
  }

  for (const k of DATE_KEYS) {
    if (typeof clean[k] === "string") {
      const d = new Date(clean[k] as string);
      if (Number.isNaN(d.getTime())) delete clean[k];
      else clean[k] = d;
    }
  }

  return clean;
}
