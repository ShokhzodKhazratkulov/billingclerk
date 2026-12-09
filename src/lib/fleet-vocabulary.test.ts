import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  TRUCK_STATUSES,
  TRUCK_OWNERSHIP_TYPES,
  TRAILER_STATUSES,
  TRAILER_TYPES,
  truckCreateSchema,
  trailerCreateSchema,
} from "./fleet-vocabulary";

/**
 * Fleet vocabulary tests (Trip Operations PR 1).
 *
 * Two jobs. The first is ordinary: the zod schemas accept what the columns
 * accept and reject what they don't.
 *
 * The second is the one that matters. src/lib/validation.ts:37-42 states the
 * house contract — "these MIRROR the DB CHECK constraints… Keep both lists in
 * lockstep with the migration" — but until now that was a COMMENT. Nothing
 * failed if someone widened a zod enum and forgot the migration, or dropped a
 * CHECK member and left the array. The drift shows up in production as a P2010
 * from a constraint violation on a value the API happily accepted.
 *
 * The lockstep block below reads the migration SQL off disk and diffs each
 * CHECK's literal value set against the corresponding `as const` array. It is
 * the first automated enforcement of that contract in this repo, and it needs
 * no database — it is a pure file read, so it runs in every environment.
 */
const MIGRATION_PATH = path.join(
  process.cwd(),
  "prisma/migrations/20260811160000_fleet_assets_foundation/migration.sql"
);

/**
 * Pull the literal set out of a named CHECK constraint in the migration text.
 *
 * Anchors on the constraint NAME rather than the column so a renamed constraint
 * fails loudly instead of silently matching a neighbour, then takes the first
 * `IN (...)` group after it. That handles both the bare form
 * (`CHECK ("status" IN (...))`) and the nullable form
 * (`CHECK ("ownershipType" IS NULL OR "ownershipType" IN (...))`) with one path.
 */
function checkLiterals(sql: string, constraintName: string): string[] {
  const at = sql.indexOf(`CONSTRAINT "${constraintName}"`);
  if (at === -1) {
    throw new Error(
      `CHECK constraint "${constraintName}" is not present in ${MIGRATION_PATH}`
    );
  }
  // A generous window: the longest of these constraints is well under 400 chars,
  // and bounding it stops a missing IN from matching the NEXT constraint's set.
  const window = sql.slice(at, at + 400);
  const inGroup = /\bIN\s*\(([^)]*)\)/.exec(window);
  if (!inGroup) {
    throw new Error(`CHECK constraint "${constraintName}" has no IN (...) set`);
  }
  return Array.from(inGroup[1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
}

describe("fleet vocabulary — zod edge behavior", () => {
  it("truck status accepts the two real members and rejects near-misses", () => {
    expect(truckCreateSchema.safeParse({ unitNumber: "101", status: "Active" }).success).toBe(true);
    expect(
      truckCreateSchema.safeParse({ unitNumber: "101", status: "OutOfService" }).success
    ).toBe(true);
    // 'Archived' is the single most likely wrong guess: every other soft-delete
    // table in this schema carries a status member for it. Truck deliberately
    // does not — `archivedAt` is the only tombstone, because the partial unique
    // indexes key on it and two tombstone signals drift apart.
    expect(truckCreateSchema.safeParse({ unitNumber: "101", status: "Archived" }).success).toBe(
      false
    );
    // Case matters — the DB CHECK is case-sensitive.
    expect(truckCreateSchema.safeParse({ unitNumber: "101", status: "active" }).success).toBe(
      false
    );
  });

  it("status defaults to Active when omitted, matching the column default", () => {
    const parsed = truckCreateSchema.parse({ unitNumber: "101" });
    expect(parsed.status).toBe("Active");
    const trailer = trailerCreateSchema.parse({
      unitNumber: "T-1",
      trailerType: "CarHauler",
      nominalVehicleCapacity: 9,
    });
    expect(trailer.status).toBe("Active");
    expect(trailer.enclosed).toBe(false);
    expect(trailer.inoperableCapable).toBe(false);
  });

  it("trailerType is the form factor only — 'Enclosed' is not a member", () => {
    // The open/enclosed axis is the separate `enclosed` boolean. Offering
    // "Enclosed" as a type would make ("Flatbed", enclosed=true) and
    // ("Enclosed", enclosed=false) both expressible and contradictory.
    expect(
      trailerCreateSchema.safeParse({
        unitNumber: "T-1",
        trailerType: "Enclosed",
        nominalVehicleCapacity: 9,
      }).success
    ).toBe(false);
    expect(
      trailerCreateSchema.safeParse({
        unitNumber: "T-1",
        trailerType: "CarHauler",
        nominalVehicleCapacity: 9,
        enclosed: true,
      }).success
    ).toBe(true);
  });

  it("capacity must be >= 1, mirroring Trailer_capacity_check", () => {
    // A zero-capacity trailer would make the capacity engine block every trip
    // on it rather than raise — silent wrongness, the worst kind.
    for (const capacity of [0, -1]) {
      expect(
        trailerCreateSchema.safeParse({
          unitNumber: "T-1",
          trailerType: "CarHauler",
          nominalVehicleCapacity: capacity,
        }).success
      ).toBe(false);
    }
    expect(
      trailerCreateSchema.safeParse({
        unitNumber: "T-1",
        trailerType: "CarHauler",
        nominalVehicleCapacity: 1,
      }).success
    ).toBe(true);
    // Non-integers are rejected: capacity is whole vehicles.
    expect(
      trailerCreateSchema.safeParse({
        unitNumber: "T-1",
        trailerType: "CarHauler",
        nominalVehicleCapacity: 9.5,
      }).success
    ).toBe(false);
  });

  it("unit number is trimmed and cannot be blank", () => {
    // Whitespace-only would look distinct to the partial unique index while
    // rendering as empty in the UI.
    expect(truckCreateSchema.safeParse({ unitNumber: "   " }).success).toBe(false);
    expect(truckCreateSchema.parse({ unitNumber: "  101  " }).unitNumber).toBe("101");
  });

  it("odometer is non-negative whole miles, mirroring Truck_odometer_check", () => {
    expect(truckCreateSchema.safeParse({ unitNumber: "101", odometer: -1 }).success).toBe(false);
    expect(truckCreateSchema.safeParse({ unitNumber: "101", odometer: 0 }).success).toBe(true);
  });

  it("maxCargoWeightLbs must be > 0 when present, mirroring Trailer_weight_check", () => {
    const base = { unitNumber: "T-1", trailerType: "CarHauler", nominalVehicleCapacity: 9 };
    expect(trailerCreateSchema.safeParse({ ...base, maxCargoWeightLbs: 0 }).success).toBe(false);
    expect(trailerCreateSchema.safeParse({ ...base, maxCargoWeightLbs: 1 }).success).toBe(true);
    expect(trailerCreateSchema.safeParse({ ...base, maxCargoWeightLbs: null }).success).toBe(true);
  });
});

describe("fleet vocabulary — LOCKSTEP with the migration's CHECK constraints", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");

  // Sorted comparison: the CHECK's declaration order is not part of the
  // contract, only its membership.
  const sameSet = (a: readonly string[], b: readonly string[]) =>
    expect([...b].sort()).toEqual([...a].sort());

  it("Truck_status_check matches TRUCK_STATUSES", () => {
    sameSet(TRUCK_STATUSES, checkLiterals(sql, "Truck_status_check"));
  });

  it("Truck_ownershipType_check matches TRUCK_OWNERSHIP_TYPES", () => {
    sameSet(TRUCK_OWNERSHIP_TYPES, checkLiterals(sql, "Truck_ownershipType_check"));
  });

  it("Trailer_status_check matches TRAILER_STATUSES", () => {
    sameSet(TRAILER_STATUSES, checkLiterals(sql, "Trailer_status_check"));
  });

  it("Trailer_trailerType_check matches TRAILER_TYPES", () => {
    sameSet(TRAILER_TYPES, checkLiterals(sql, "Trailer_trailerType_check"));
  });

  it("no status vocabulary smuggles in an 'Archived' member", () => {
    // The tombstone invariant, asserted from BOTH sides: the TS arrays and the
    // SQL the database actually enforces.
    for (const members of [TRUCK_STATUSES, TRAILER_STATUSES]) {
      expect(members).not.toContain("Archived");
    }
    for (const name of ["Truck_status_check", "Trailer_status_check"]) {
      expect(checkLiterals(sql, name)).not.toContain("Archived");
    }
  });
});
