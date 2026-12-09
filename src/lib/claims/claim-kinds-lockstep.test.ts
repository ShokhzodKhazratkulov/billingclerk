import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { INSPECTION_PHASES } from "../inspection-shared";
import {
  CLAIM_COST_CATEGORIES,
  CLAIM_COST_DIRECTIONS,
  CLAIM_LINK_PHASES,
  CLAIM_STATUSES,
  CLAIM_TYPES,
  COST_DIRECTIONS_THAT_ADD,
  COST_DIRECTIONS_THAT_SUBTRACT,
} from "./claim-kinds";

/**
 * LOCKSTEP (C-24, spec §8.14): every closed vocabulary in claim-kinds.ts
 * mirrors a CHECK constraint in the LATEST migration that DEFINES it. Modeled
 * on src/lib/compliance/compliance-catalog-lockstep.test.ts (R-2: resolve by
 * folder sort so a widening DROP + re-ADD migration is picked up with no
 * edit; a DROP-only migration does not "define" and is skipped).
 *
 * R-2 mitigation from spec §14: a same-named constraint copy-pasted onto a
 * DIFFERENT table would also resolve here, so every parse asserts the table
 * context (`CREATE TABLE public."<Table>"` / `ALTER TABLE public."<Table>"`)
 * around the match.
 *
 * The sign-set exhaustiveness lives here too: ADD ∪ SUBTRACT == DIRECTIONS
 * and ADD ∩ SUBTRACT == ∅, so a direction added to the vocabulary but to
 * neither sign set fails loudly (the settlement-kinds.ts $4,816 lesson).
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

/** The CHECK body, comment-stripped, AND the table the defining statement
 *  belongs to (the nearest preceding CREATE TABLE / ALTER TABLE). */
function locateConstraint(sql: string, constraintName: string): { body: string; table: string } {
  const stripped = stripSqlComments(sql);
  const addMarker = `ADD CONSTRAINT "${constraintName}"`;
  let start = stripped.lastIndexOf(addMarker);
  if (start === -1) start = stripped.lastIndexOf(`CONSTRAINT "${constraintName}"`);
  expect(start, `${constraintName} body not found`).toBeGreaterThan(-1);
  const body = stripped.slice(start, stripped.indexOf(";", start));
  const before = stripped.slice(0, start);
  const tableMatches = [...before.matchAll(/(?:CREATE|ALTER)\s+TABLE\s+(?:public\.)?"([^"]+)"/g)];
  const table = tableMatches.at(-1)?.[1] ?? "";
  return { body, table };
}

function parseSimpleCheck(sql: string, constraintName: string, expectedTable: string): string[] {
  const { body, table } = locateConstraint(sql, constraintName);
  expect(table, `${constraintName} must be defined on "${expectedTable}" (R-2 table context)`).toBe(expectedTable);
  const inGroup = /\bIN\s*\(([^)]*)\)/.exec(body);
  expect(inGroup, `no IN (...) set found for ${constraintName}`).not.toBeNull();
  return Array.from(inGroup![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
}

describe("claim-kinds — LOCKSTEP with the DB CHECK constraints (C-24)", () => {
  it("Claim_claimType_check equals CLAIM_TYPES", () => {
    const { sql } = latestDefiningMigration("Claim_claimType_check");
    expect([...parseSimpleCheck(sql, "Claim_claimType_check", "Claim")].sort()).toEqual([...CLAIM_TYPES].sort());
  });

  it("Claim_status_check equals CLAIM_STATUSES", () => {
    const { sql } = latestDefiningMigration("Claim_status_check");
    expect([...parseSimpleCheck(sql, "Claim_status_check", "Claim")].sort()).toEqual([...CLAIM_STATUSES].sort());
  });

  it("ClaimCost_category_check equals CLAIM_COST_CATEGORIES", () => {
    const { sql } = latestDefiningMigration("ClaimCost_category_check");
    expect([...parseSimpleCheck(sql, "ClaimCost_category_check", "ClaimCost")].sort()).toEqual(
      [...CLAIM_COST_CATEGORIES].sort()
    );
  });

  it("ClaimCost_direction_check equals CLAIM_COST_DIRECTIONS", () => {
    const { sql } = latestDefiningMigration("ClaimCost_direction_check");
    expect([...parseSimpleCheck(sql, "ClaimCost_direction_check", "ClaimCost")].sort()).toEqual(
      [...CLAIM_COST_DIRECTIONS].sort()
    );
  });

  it("ClaimDamageLink_phase_check equals CLAIM_LINK_PHASES", () => {
    const { sql } = latestDefiningMigration("ClaimDamageLink_phase_check");
    expect([...parseSimpleCheck(sql, "ClaimDamageLink_phase_check", "ClaimDamageLink")].sort()).toEqual(
      [...CLAIM_LINK_PHASES].sort()
    );
  });

  it("CLAIM_LINK_PHASES equals INSPECTION_PHASES (imported here, never in the leaf)", () => {
    expect([...CLAIM_LINK_PHASES].sort()).toEqual([...INSPECTION_PHASES].sort());
  });

  it("sign sets: ADD ∪ SUBTRACT == CLAIM_COST_DIRECTIONS and ADD ∩ SUBTRACT == ∅", () => {
    const union = new Set<string>([...COST_DIRECTIONS_THAT_ADD, ...COST_DIRECTIONS_THAT_SUBTRACT]);
    expect([...union].sort()).toEqual([...CLAIM_COST_DIRECTIONS].sort());
    const intersection = [...COST_DIRECTIONS_THAT_ADD].filter((d) => COST_DIRECTIONS_THAT_SUBTRACT.has(d));
    expect(intersection).toEqual([]);
  });

  it("the defining migration is the claims spine (until a widening migration lands)", () => {
    const { path } = latestDefiningMigration("Claim_status_check");
    expect(path).toContain("20260830100000_claims_spine");
  });
});
