import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_TRIP_MAPBOX_ID_LENGTH } from "./location-search-contract";
import {
  TRIP_PLANNING_CANDIDATE_COMMANDS,
  TRIP_PLANNING_CANDIDATE_STATUSES,
} from "./planning-candidate-contract";

const migration = readFileSync(resolve(
  process.cwd(),
  "prisma/migrations/20260824170000_trip_planning_candidates/migration.sql"
), "utf8");

const mapboxIdBound = readFileSync(resolve(
  process.cwd(),
  "prisma/migrations/20260825120000_trip_candidate_mapbox_id_bound/migration.sql"
), "utf8");

function tableRlsSection(table: string, nextTable?: string): string {
  const start = migration.indexOf(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY;`);
  const end = nextTable
    ? migration.indexOf(`ALTER TABLE public."${nextTable}" ENABLE ROW LEVEL SECURITY;`, start)
    : migration.lastIndexOf("COMMIT;");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return migration.slice(start, end);
}

describe("Trip planning candidate migration", () => {
  it("is one forward-only transaction with isolated planning tables", () => {
    expect(migration.trimStart().indexOf("BEGIN;")).toBeGreaterThan(-1);
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(migration).toContain('CREATE TABLE public."TripPlanningCandidate"');
    expect(migration).toContain('CREATE TABLE public."TripPlanningCandidateCommand"');
    const candidateSection = migration.slice(
      migration.indexOf('CREATE TABLE public."TripPlanningCandidate"'),
      migration.indexOf('CREATE TABLE public."TripPlanningCandidateCommand"')
    );
    for (const forbidden of ["Order", "Load", "TripLoad", "Invoice", "Settlement", "VehicleMovement"]) {
      expect(candidateSection).not.toContain(`REFERENCES public."${forbidden}"`);
    }
    expect(candidateSection).toContain(
      'FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")'
    );
    expect(candidateSection).toContain('ON DELETE SET NULL ("tripId")');
  });

  it("pins UUID/scenario identity, cents, capacity, status, and command parity", () => {
    expect(migration).toContain('CONSTRAINT "TripPlanningCandidate_id_check"');
    expect(migration).toContain('"provisionalGrossCents" BETWEEN 0 AND 2147483647');
    expect(migration).toContain('"capacityUnits" BETWEEN 1 AND 12');
    for (const status of TRIP_PLANNING_CANDIDATE_STATUSES) {
      expect(migration).toContain(`'${status}'`);
    }
    for (const command of TRIP_PLANNING_CANDIDATE_COMMANDS) {
      expect(migration).toContain(`'${command}'`);
    }
    expect(migration).not.toContain("'update_details'");
    expect(migration).not.toContain("'replace_locations'");
  });

  it("widens both Mapbox id CHECKs to the wire bound in one additive transaction", () => {
    expect(mapboxIdBound.trimStart().indexOf("BEGIN;")).toBeGreaterThan(-1);
    expect(mapboxIdBound.trimEnd().endsWith("COMMIT;")).toBe(true);
    for (const endpoint of ["pickup", "delivery"] as const) {
      expect(mapboxIdBound).toContain(
        `DROP CONSTRAINT "TripPlanningCandidate_${endpoint}_text_check"`
      );
      expect(mapboxIdBound).toContain(
        `length("${endpoint}MapboxId") BETWEEN 1 AND ${MAX_TRIP_MAPBOX_ID_LENGTH}`
      );
    }
    // Widening only: no column rewrite, no data movement, no dropped column.
    expect(mapboxIdBound).not.toContain("DROP COLUMN");
    expect(mapboxIdBound).not.toContain("ALTER COLUMN");
    expect(mapboxIdBound).not.toContain('MapboxId") BETWEEN 1 AND 500');
    // Applied history is never edited in place; the original 500 bound stays
    // exactly as it shipped and is superseded by the migration above.
    expect(migration).toContain('length("pickupMapboxId") BETWEEN 1 AND 500');
  });

  it("forces table-local RLS and leaves the command ledger append-only", () => {
    const candidate = tableRlsSection(
      "TripPlanningCandidate",
      "TripPlanningCandidateCommand"
    );
    expect(candidate).toContain('ALTER TABLE public."TripPlanningCandidate" FORCE ROW LEVEL SECURITY;');
    expect(candidate).toContain("FOR SELECT USING");
    expect(candidate).toContain("FOR INSERT WITH CHECK");
    expect(candidate).toContain("FOR UPDATE");
    expect(candidate).toContain("WITH CHECK");
    expect(candidate).not.toContain("FOR DELETE");

    const commands = tableRlsSection("TripPlanningCandidateCommand");
    expect(commands).toContain('ALTER TABLE public."TripPlanningCandidateCommand" FORCE ROW LEVEL SECURITY;');
    expect(commands).toContain("FOR SELECT USING");
    expect(commands).toContain("FOR INSERT WITH CHECK");
    expect(commands).not.toContain("FOR UPDATE");
    expect(commands).not.toContain("FOR DELETE");
  });
});
