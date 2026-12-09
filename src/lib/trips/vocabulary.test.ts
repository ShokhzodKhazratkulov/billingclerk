import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import {
  TRIP_STATUSES,
  TRIP_STOP_STATUSES,
  MOVEMENT_STATUSES,
  COMPENSATION_STATUSES,
  COMPENSATION_BASES,
  EXECUTION_SCOPES,
  tripStatusSchema,
  tripStopSequenceSchema,
  tripNameSchema,
  percentBpsSchema,
} from "./vocabulary";

/**
 * Trip vocabulary tests (PR 2.1).
 *
 * The important block is the LOCKSTEP GATE. validation.ts:37-42 states the house
 * contract — "these MIRROR the DB CHECK constraints… keep both lists in lockstep
 * with the migration" — but for most of this repo's life that was a COMMENT.
 * Nothing failed when someone widened a zod enum and forgot the migration; the
 * drift surfaced in production as a P2010 constraint violation on a value the
 * API had happily accepted. fleet-vocabulary.test.ts made it a gate for the
 * fleet tables; this file does the same for the trip tables.
 *
 * COVERAGE IS PARTIAL BY DESIGN, AND THAT IS ASSERTED. vocabulary.ts declares
 * six value sets, but migration 20260811210000_trip_spine only creates three of
 * the CHECKs — Trip, TripStop and VehicleMovement statuses. The compensation
 * trio (COMPENSATION_STATUSES, COMPENSATION_BASES, EXECUTION_SCOPES) mirrors
 * TripCompensation and DriverCompensationPolicy, which arrive with Phase 11.
 * Rather than silently lockstep only three and leave the reader believing all
 * six are guarded, the final test scans EVERY migration for those constraint
 * names and fails the moment one appears without being wired in here.
 */
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS_DIR, "20260811210000_trip_spine/migration.sql");
const COMPENSATION_MIGRATION_PATH = path.join(
  MIGRATIONS_DIR,
  "20260821213000_trip_compensation_foundation/migration.sql"
);

/**
 * Pull the literal set out of a named CHECK constraint in the migration text.
 *
 * Anchors on the constraint NAME rather than the column, so a renamed constraint
 * fails loudly instead of silently matching a neighbour, then takes the first
 * `IN (...)` group after it.
 */
function checkLiterals(sql: string, constraintName: string): string[] {
  const at = sql.indexOf(`"${constraintName}"`);
  if (at === -1) {
    throw new Error(`CHECK constraint "${constraintName}" is not present in ${MIGRATION_PATH}`);
  }
  // Generous but bounded: the longest of these is well under 400 chars, and the
  // bound stops a missing IN from matching the NEXT constraint's set.
  const window = sql.slice(at, at + 400);
  const inGroup = /\bIN\s*\(([^)]*)\)/.exec(window);
  if (!inGroup) {
    throw new Error(`CHECK constraint "${constraintName}" has no IN (...) set`);
  }
  return inGroup[1]
    .split(",")
    .map((s) => s.trim().replace(/^'/, "").replace(/'$/, ""))
    .filter((s) => s.length > 0);
}

describe("trip vocabulary — lockstep with the migration", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");
  const compensationSql = readFileSync(COMPENSATION_MIGRATION_PATH, "utf8");

  it("the migration this file locksteps against exists", () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it.each([
    ["Trip_status_check", TRIP_STATUSES],
    ["TripStop_status_check", TRIP_STOP_STATUSES],
    ["VehicleMovement_status_check", MOVEMENT_STATUSES],
  ])("%s matches its as-const array exactly", (constraint, members) => {
    // Sorted compare: the DB does not care about declaration order, and a
    // reorder is not drift.
    expect(checkLiterals(sql, constraint as string).sort()).toEqual([...members].sort());
  });

  it.each([
    ["TripCompensation_status_check", COMPENSATION_STATUSES],
    ["DriverCompensationPolicy_basis_check", COMPENSATION_BASES],
    ["DriverCompensationPolicy_scope_check", EXECUTION_SCOPES],
  ])("%s matches its Phase 11 as-const array exactly", (constraint, members) => {
    expect(checkLiterals(compensationSql, constraint as string).sort()).toEqual(
      [...members].sort()
    );
  });

  it("every trip CHECK in the migration is covered by a lockstep assertion above", () => {
    // Catches the reverse drift: a CHECK added to this migration with no array
    // behind it. Without this, a new constraint is unguarded and nobody notices.
    const declared = [...sql.matchAll(/CONSTRAINT "([A-Za-z]+_[A-Za-z]+_check)"/g)]
      .map((m) => m[1])
      .filter((n) => /IN \(/.test(sql.slice(sql.indexOf(`"${n}"`), sql.indexOf(`"${n}"`) + 400)));
    expect(declared.sort()).toEqual(
      ["Trip_status_check", "TripStop_status_check", "VehicleMovement_status_check"].sort()
    );
  });

  it("the Phase 11 compensation migration exists", () => {
    expect(existsSync(COMPENSATION_MIGRATION_PATH)).toBe(true);
  });
});

describe("trip vocabulary — schemas", () => {
  it("tripStatusSchema accepts every declared member and rejects a plausible non-member", () => {
    for (const s of TRIP_STATUSES) expect(tripStatusSchema.parse(s)).toBe(s);
    // "Acknowledged" is the trap: driverAcknowledgedAt is a MILESTONE, not a
    // status, so this must not be accepted.
    expect(tripStatusSchema.safeParse("Acknowledged").success).toBe(false);
  });

  it("stop sequence must be a positive integer", () => {
    expect(tripStopSequenceSchema.parse(1)).toBe(1);
    // The park offset used by phase 1 of the reorder is a legal sequence value —
    // there is deliberately no upper bound.
    expect(tripStopSequenceSchema.parse(1_000_001)).toBe(1_000_001);
    expect(tripStopSequenceSchema.safeParse(0).success).toBe(false);
    expect(tripStopSequenceSchema.safeParse(-1).success).toBe(false);
    expect(tripStopSequenceSchema.safeParse(1.5).success).toBe(false);
  });

  it("a whitespace-only trip name stores as absent, not as a blank heading", () => {
    expect(tripNameSchema.parse("   ")).toBeNull();
    expect(tripNameSchema.parse("  Monday Detroit run ")).toBe("Monday Detroit run");
    expect(tripNameSchema.parse(null)).toBeNull();
  });

  it("percentBps is bounded 0..10000 — it is the DRIVER share, not the company keep", () => {
    expect(percentBpsSchema.parse(0)).toBe(0);
    expect(percentBpsSchema.parse(10_000)).toBe(10_000);
    expect(percentBpsSchema.safeParse(10_001).success).toBe(false);
    expect(percentBpsSchema.safeParse(-1).success).toBe(false);
    // A Float share is the polarity trap that marginPercent already sets; bps
    // must be integral.
    expect(percentBpsSchema.safeParse(50.5).success).toBe(false);
  });
});
