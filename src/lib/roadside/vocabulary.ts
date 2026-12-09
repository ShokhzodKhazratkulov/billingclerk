/**
 * THE roadside vocabulary: FMCSA inspection levels, the unit a violation is
 * written against, the inspection status and its transition table, and the
 * two shape rules the database also carries. Declared ONCE here, mirrored by
 * the CHECK constraints in prisma/migrations/20260830110000_roadside_register
 * (RoadsideInspection_level_check, _driver_required_check, _status_check,
 * _inspectionTime_check, RoadsideViolation_unitType_check, _fineCents_check),
 * lockstep-asserted by roadside-lockstep.test.ts (C-24).
 *
 * ZERO-SERVER-IMPORT MODULE. It imports nothing at all. The register page, the
 * drawer, the violation form and the nav all render these labels, so this
 * must never drag Prisma/db/with-org into the browser bundle (C-8,
 * docs/DEFECT_LOG.md heading "C-8 · Client/server or bundle boundary drift").
 * roadside.zero-import.test.ts walks the transitive graph.
 *
 * Membership is declared EXPLICITLY per set (C-25): nothing here is the
 * complement of something else. Every status is a LABEL and every unitType
 * is a LABEL; neither is a sign discriminator (C-24) — there is no money sign
 * in this register, only magnitudes.
 */

/** FMCSA North American Standard inspection levels, as printed on the report. */
export const ROADSIDE_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type RoadsideLevel = (typeof ROADSIDE_LEVELS)[number];

export const ROADSIDE_LEVEL_LABELS: Readonly<Record<RoadsideLevel, string>> = {
  1: "Level 1 · North American Standard",
  2: "Level 2 · Walk-around driver/vehicle",
  3: "Level 3 · Driver/credential/administrative",
  4: "Level 4 · Special inspection",
  5: "Level 5 · Vehicle-only",
  6: "Level 6 · Enhanced NAS (radioactive)",
  7: "Level 7 · Jurisdictional mandated",
  8: "Level 8 · North American Standard electronic",
};

/**
 * Levels that legitimately carry NO driver. Level 5 is Vehicle-Only by FMCSA
 * definition (a terminal/no-driver inspection) — an FMCSA rule, not a label
 * (C-64). Mirrors RoadsideInspection_driver_required_check
 * (`"driverId" IS NOT NULL OR "level" = 5`).
 */
export const DRIVERLESS_LEVELS: readonly RoadsideLevel[] = [5];

export function levelRequiresDriver(level: number): boolean {
  return !DRIVERLESS_LEVELS.includes(level as RoadsideLevel);
}

export function isRoadsideLevel(value: unknown): value is RoadsideLevel {
  return typeof value === "number" && (ROADSIDE_LEVELS as readonly number[]).includes(value);
}

/** Which unit a violation was written against. Mirrors RoadsideViolation_unitType_check. */
export const ROADSIDE_UNIT_TYPES = ["Driver", "Truck", "Trailer"] as const;
export type RoadsideUnitType = (typeof ROADSIDE_UNIT_TYPES)[number];

export const ROADSIDE_UNIT_TYPE_LABELS: Readonly<Record<RoadsideUnitType, string>> = {
  Driver: "Driver",
  Truck: "Power unit",
  Trailer: "Trailer",
};

export function isRoadsideUnitType(value: unknown): value is RoadsideUnitType {
  return typeof value === "string" && (ROADSIDE_UNIT_TYPES as readonly string[]).includes(value);
}

/**
 * Inspection status. Mirrors RoadsideInspection_status_check.
 *
 *   Open                — entered; violations may be added/edited/removed.
 *   CorrectionCertified — the carrier certified every violation corrected
 *                         (correctedAt + certifiedByEmail stamped, C-30);
 *                         violations are FROZEN from here on.
 *   Closed              — terminal for day-to-day work; reachable from Open
 *                         (clean report, no violations) or from
 *                         CorrectionCertified. Admin may reopen.
 */
export const ROADSIDE_STATUSES = ["Open", "CorrectionCertified", "Closed"] as const;
export type RoadsideStatus = (typeof ROADSIDE_STATUSES)[number];

export const ROADSIDE_STATUS_LABELS: Readonly<Record<RoadsideStatus, string>> = {
  Open: "Open",
  CorrectionCertified: "Correction certified",
  Closed: "Closed",
};

export function isRoadsideStatus(value: unknown): value is RoadsideStatus {
  return typeof value === "string" && (ROADSIDE_STATUSES as readonly string[]).includes(value);
}

/** The three transitions. Preconditions live in write.ts (they read rows);
 *  the FROM/TO table lives here so the client can mirror it without a
 *  server import. */
export const ROADSIDE_TRANSITIONS = ["certify", "close", "reopen"] as const;
export type RoadsideTransition = (typeof ROADSIDE_TRANSITIONS)[number];

/** The subset the generic `[id]/status` route accepts — certify has its own
 *  route and body. Declared EXPLICITLY, never derived as "transitions minus
 *  certify" (C-25); vocabulary.test.ts asserts it is a strict subset. */
export const ROADSIDE_STATUS_ACTIONS = ["close", "reopen"] as const;
export type RoadsideStatusAction = (typeof ROADSIDE_STATUS_ACTIONS)[number];

/**
 * The transition table. EXPLICIT membership (C-25): every legal (from, action)
 * pair is listed; anything absent is illegal. roadside-lockstep.test.ts does
 * not parse this (the DB cannot express a transition), but
 * vocabulary.test.ts asserts it exhaustively and write.ts calls
 * `nextStatus()` — never a literal comparison — for every transition (C-2).
 */
const TRANSITION_TABLE: Readonly<Record<RoadsideTransition, Readonly<Partial<Record<RoadsideStatus, RoadsideStatus>>>>> = {
  certify: { Open: "CorrectionCertified" },
  close: { Open: "Closed", CorrectionCertified: "Closed" },
  reopen: { CorrectionCertified: "Open", Closed: "Open" },
};

/** The status a transition leads to from `from`, or null when the pair is illegal. */
export function nextStatus(from: RoadsideStatus, action: RoadsideTransition): RoadsideStatus | null {
  return TRANSITION_TABLE[action][from] ?? null;
}

/** Whether violations may be added/edited/removed in this status. ONLY Open. */
export function violationsMutable(status: RoadsideStatus): boolean {
  return status === "Open";
}

/**
 * "HH:MM" 24-hour clock, as written on the paper report. The SAME pattern
 * text appears in RoadsideInspection_inspectionTime_check; the lockstep test
 * compares the two strings byte-for-byte, so edit both or neither.
 */
export const INSPECTION_TIME_PATTERN = "^([01][0-9]|2[0-3]):[0-5][0-9]$";
export const INSPECTION_TIME_RE = new RegExp(INSPECTION_TIME_PATTERN);

/** Per-violation fine ceiling, integer cents ($1,000,000). Mirrors
 *  RoadsideViolation_fineCents_check's upper bound. */
export const MAX_FINE_CENTS = 100_000_000;

/** Defensive per-report cardinality ceiling. The writer checks this while
 * holding the parent inspection lock, so concurrent adds cannot both cross
 * it. It bounds detail payloads and the serialized work of every mutation. */
export const MAX_ROADSIDE_VIOLATIONS = 100;

/** Text limits mirrored by the two *_text_check constraints — EVERY column
 *  they bound, set-equal both ways (roadside-lockstep.test.ts, C-24). The
 *  storage-side three are enforced by the report route (filename) and by
 *  putDocument's key shape (key ≈ 180 chars, well under 500). */
export const ROADSIDE_TEXT_LIMITS = {
  reportNumber: 40,
  state: 40,
  city: 120,
  locationNote: 500,
  certifiedByEmail: 200,
  certificationNote: 2000,
  reportFileKey: 500,
  reportFilename: 300,
  section: 40,
  code: 40,
  description: 1000,
  correctionNote: 2000,
} as const;
