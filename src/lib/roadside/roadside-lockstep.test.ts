import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { stripSqlComments } from "../sql-comment-strip";
import {
  DRIVERLESS_LEVELS,
  INSPECTION_TIME_PATTERN,
  MAX_FINE_CENTS,
  ROADSIDE_LEVELS,
  ROADSIDE_TEXT_LIMITS,
  ROADSIDE_STATUSES,
  ROADSIDE_UNIT_TYPES,
} from "./vocabulary";

/**
 * LOCKSTEP (C-24) between src/lib/roadside/vocabulary.ts and the six CHECK
 * constraints of the roadside register migration. The resolver is the
 * compliance-catalog-lockstep.test.ts shape (:43-69), copied: it finds the
 * LATEST migration that DEFINES each constraint (`CONSTRAINT "name" … CHECK`
 * within a 40-character window), never a hardcoded path, so the day a
 * widening migration DROP + re-ADDs a CHECK this test starts reading THAT
 * file with zero edit.
 *
 * R-1 (ARCH-SPEC-tree2 §14): the 40-char window is MEASURED below — a
 * 60-character comment between CONSTRAINT and CHECK makes the resolver throw
 * "No migration defines …" (loud), because this tree's CHECKs exist in ONE
 * migration only. Falsified by adding "Resolved" to ROADSIDE_STATUSES → red.
 */
const MIGRATIONS_DIR = join(process.cwd(), "prisma/migrations");

function definesConstraint(sql: string, constraintName: string): boolean {
  return new RegExp(`CONSTRAINT\\s+"${constraintName}"[\\s\\S]{0,40}?CHECK`).test(sql);
}

function latestDefiningMigration(constraintName: string, dir: string = MIGRATIONS_DIR): { path: string; sql: string } {
  const folders = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  let found: { path: string; sql: string } | null = null;
  for (const folder of folders) {
    const path = join(dir, folder, "migration.sql");
    let sql: string;
    try {
      sql = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (definesConstraint(sql, constraintName)) found = { path, sql };
  }
  if (!found) throw new Error(`No migration defines ${constraintName}`);
  return found;
}

function locateConstraintBody(sql: string, constraintName: string): string {
  const stripped = stripSqlComments(sql);
  let start = stripped.lastIndexOf(`ADD CONSTRAINT "${constraintName}"`);
  if (start === -1) start = stripped.lastIndexOf(`CONSTRAINT "${constraintName}"`);
  expect(start, `${constraintName} body not found in a migration that DEFINES it`).toBeGreaterThan(-1);
  return stripped.slice(start, stripped.indexOf(";", start));
}

function parseSimpleCheck(sql: string, constraintName: string): string[] {
  const body = locateConstraintBody(sql, constraintName);
  const inGroup = /\bIN\s*\(([^)]*)\)/.exec(body);
  expect(inGroup, `no IN (...) set found for ${constraintName}`).not.toBeNull();
  return Array.from(inGroup![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
}

describe("roadside vocabulary — LOCKSTEP with the DB CHECK constraints (C-24)", () => {
  it("RoadsideInspection_level_check bounds equal ROADSIDE_LEVELS exactly", () => {
    const { sql } = latestDefiningMigration("RoadsideInspection_level_check");
    const body = locateConstraintBody(sql, "RoadsideInspection_level_check");
    const lo = /"level"\s*>=\s*(\d+)/.exec(body);
    const hi = /"level"\s*<=\s*(\d+)/.exec(body);
    expect(lo).not.toBeNull();
    expect(hi).not.toBeNull();
    const dbLevels: number[] = [];
    for (let n = Number(lo![1]); n <= Number(hi![1]); n += 1) dbLevels.push(n);
    expect(dbLevels).toEqual([...ROADSIDE_LEVELS]);
  });

  it("RoadsideInspection_driver_required_check literals equal DRIVERLESS_LEVELS", () => {
    const { sql } = latestDefiningMigration("RoadsideInspection_driver_required_check");
    const body = locateConstraintBody(sql, "RoadsideInspection_driver_required_check");
    const literals = Array.from(body.matchAll(/"level"\s*=\s*(\d+)/g)).map((m) => Number(m[1]));
    expect(literals.sort()).toEqual([...DRIVERLESS_LEVELS].sort());
    expect(body).toMatch(/"driverId"\s+IS NOT NULL/);
  });

  it("RoadsideInspection_status_check equals ROADSIDE_STATUSES", () => {
    const { sql } = latestDefiningMigration("RoadsideInspection_status_check");
    expect([...parseSimpleCheck(sql, "RoadsideInspection_status_check")].sort()).toEqual([...ROADSIDE_STATUSES].sort());
  });

  it("RoadsideViolation_unitType_check equals ROADSIDE_UNIT_TYPES", () => {
    const { sql } = latestDefiningMigration("RoadsideViolation_unitType_check");
    expect([...parseSimpleCheck(sql, "RoadsideViolation_unitType_check")].sort()).toEqual([...ROADSIDE_UNIT_TYPES].sort());
  });

  it("RoadsideInspection_inspectionTime_check's regex TEXT is byte-equal to INSPECTION_TIME_PATTERN", () => {
    const { sql } = latestDefiningMigration("RoadsideInspection_inspectionTime_check");
    const body = locateConstraintBody(sql, "RoadsideInspection_inspectionTime_check");
    const pattern = /~\s*'([^']+)'/.exec(body);
    expect(pattern).not.toBeNull();
    expect(pattern![1]).toBe(INSPECTION_TIME_PATTERN);
  });

  it("RoadsideViolation_fineCents_check's upper bound equals MAX_FINE_CENTS and the lower bound is 0", () => {
    const { sql } = latestDefiningMigration("RoadsideViolation_fineCents_check");
    const body = locateConstraintBody(sql, "RoadsideViolation_fineCents_check");
    expect(Number(/"fineCents"\s*<=\s*(\d+)/.exec(body)![1])).toBe(MAX_FINE_CENTS);
    expect(Number(/"fineCents"\s*>=\s*(\d+)/.exec(body)![1])).toBe(0);
  });

  it("ROADSIDE_TEXT_LIMITS equals the union of RoadsideInspection_text_check + RoadsideViolation_text_check bounds, set-equal BOTH ways (panel L1-F3)", () => {
    const dbLimits: Record<string, number> = {};
    for (const name of ["RoadsideInspection_text_check", "RoadsideViolation_text_check"]) {
      const { sql } = latestDefiningMigration(name);
      const body = locateConstraintBody(sql, name);
      const bounds = [...body.matchAll(/length\("(\w+)"\)\s+BETWEEN\s+1\s+AND\s+(\d+)/g)];
      expect(bounds.length, `${name} parsed no bounds`).toBeGreaterThan(0);
      for (const m of bounds) dbLimits[m[1]] = Number(m[2]);
    }
    expect(dbLimits).toEqual({ ...ROADSIDE_TEXT_LIMITS });
  });

  it("R-1: the resolver's 40-char window is MEASURED — a 60-char comment between CONSTRAINT and CHECK makes it throw loudly, never resolve silently", () => {
    const real = latestDefiningMigration("RoadsideInspection_status_check");
    const tmp = mkdtempSync(join(tmpdir(), "roadside-lockstep-r1-"));
    try {
      const dir = join(tmp, basename(dirname(real.path)));
      mkdirSync(dir);
      const marker = 'CONSTRAINT "RoadsideInspection_status_check"';
      expect(real.sql).toContain(marker);
      const padded = real.sql.replace(
        marker,
        `${marker}\n    -- ${"x".repeat(60)}\n`
      );
      writeFileSync(join(dir, "migration.sql"), padded);
      expect(() => latestDefiningMigration("RoadsideInspection_status_check", tmp)).toThrow(
        /No migration defines RoadsideInspection_status_check/
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("a later migration that only DROPs a constraint does not steal resolution from the defining one", () => {
    const real = latestDefiningMigration("RoadsideInspection_status_check");
    const tmp = mkdtempSync(join(tmpdir(), "roadside-lockstep-drop-"));
    try {
      const realDir = join(tmp, basename(dirname(real.path)));
      mkdirSync(realDir);
      writeFileSync(join(realDir, "migration.sql"), real.sql);
      const dropDir = join(tmp, "29990101000000_drop_only");
      mkdirSync(dropDir);
      writeFileSync(join(dropDir, "migration.sql"), `ALTER TABLE "RoadsideInspection" DROP CONSTRAINT "RoadsideInspection_status_check";\n`);
      expect(latestDefiningMigration("RoadsideInspection_status_check", tmp).path).toBe(join(realDir, "migration.sql"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
