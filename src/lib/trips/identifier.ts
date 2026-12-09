/**
 * Trip identifier shapes.
 *
 * ZERO-SERVER-IMPORT MODULE (C-8). Both the server read path and any client
 * surface may import this.
 *
 * A dispatcher shares the human Trip CODE (`TRIP-000002`), never the internal
 * row id, so every read that resolves a Trip by identifier must accept either
 * shape. Formatting and recognition live together here so the generator and
 * the matcher cannot drift apart.
 */

/**
 * The one place a Trip code string is built. `allocateTripNumber` (the
 * tenant-scoped counter in `trip-number.ts`) is its only production caller.
 */
export function formatTripNumber(sequence: number): string {
  return `TRIP-${String(sequence).padStart(6, "0")}`;
}

/**
 * Recognizes exactly what `formatTripNumber` emits: the `TRIP-` prefix plus a
 * sequence padded to AT LEAST six digits (a sequence past 999,999 is longer,
 * never shorter). Case-insensitive because a dispatcher retypes the code by
 * hand; the stored value is always upper case.
 */
const TRIP_NUMBER_PATTERN = /^TRIP-\d{6,}$/i;

export type TripIdentifier =
  | { kind: "tripNumber"; value: string }
  | { kind: "id"; value: string };

/**
 * Classify a Trip identifier by shape. Only the Trip-code shape is routed to
 * the `tripNumber` column; everything else stays on the id column exactly as
 * before, so an unrecognized string still 404s instead of matching loosely.
 *
 * The caller MUST still scope the resulting lookup to the org: Trip codes are
 * per-tenant sequences, so the same code exists in other orgs (C-1).
 */
export function parseTripIdentifier(value: string): TripIdentifier {
  const trimmed = value.trim();
  if (TRIP_NUMBER_PATTERN.test(trimmed)) {
    return { kind: "tripNumber", value: trimmed.toUpperCase() };
  }
  return { kind: "id", value: trimmed };
}
