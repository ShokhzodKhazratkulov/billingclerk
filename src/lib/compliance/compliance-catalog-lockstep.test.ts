import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { stripSqlComments } from "../sql-comment-strip";
import {
  CDL_CLASSES,
  CDL_ENDORSEMENTS,
  COMPLIANCE_CATALOG,
  COMPLIANCE_DOC_CLASSES,
  COMPLIANCE_SUBJECT_TYPES,
} from "./catalog";

/**
 * LOCKSTEP with ComplianceDoc_catalog_check (C-24, docs/DEFECT_LOG.md, heading
 * "C-24 · A closed vocabulary doubles as a SIGN discriminator, so a new
 * member silently inverts behavior" -- cite the heading, not a line number,
 * which rots (measured: the same fact was miscited at :1025 elsewhere in this
 * tree; the heading is at :1083 today and that number will drift too).
 *
 * R-2 mitigation (spec §11/§14): a lockstep test pinned to the migration that
 * INTRODUCED a constraint stops tracking it the first time the constraint is
 * widened (SAF-3/FLT-1 will DROP + re-ADD ComplianceDoc_catalog_check in a
 * LATER migration). So this resolves the constraint from the LATEST migration
 * that DEFINES it, by scanning the migrations directory and sorting folder
 * names — never a hardcoded path to 20260828140000. The moment a widening
 * migration lands, this test starts reading THAT file instead, with zero edit.
 *
 * E4/L1-F5: "mentions the constraint name" is NOT the same as "defines it" —
 * a bare `ALTER TABLE ... DROP CONSTRAINT "ComplianceDoc_catalog_check";`
 * contains the exact constraint-name substring too. The file-resolution step
 * below requires the DEFINING shape (`CONSTRAINT "name" ... CHECK`), so a
 * DROP-only migration (the natural first half of a widening PR, landed as
 * its own commit, or a stray cleanup migration) is correctly SKIPPED rather
 * than mistaken for "the latest word on this constraint." Within the
 * resolved file, the body is then located preferring an `ADD CONSTRAINT`
 * site (the widening idiom) with a fallback to the plain `CONSTRAINT` name
 * (the original CREATE-TABLE-inline style) — so a same-file DROP-then-re-ADD
 * migration also locates the RE-ADD's body, not the DROP's.
 */
const MIGRATIONS_DIR = join(process.cwd(), "prisma/migrations");

/** True only when `sql` DEFINES (not merely mentions) `constraintName` — the
 *  name immediately followed by CHECK, allowing whitespace/newlines between
 *  (inline CREATE TABLE style has a line break there; ADD CONSTRAINT style
 *  does not). A `DROP CONSTRAINT "name";` has no CHECK after the name and so
 *  never matches. */
function definesConstraint(sql: string, constraintName: string): boolean {
  const pattern = new RegExp(`CONSTRAINT\\s+"${constraintName}"[\\s\\S]{0,40}?CHECK`);
  return pattern.test(sql);
}

/** Resolve the LATEST migration (by folder-name sort — migration folders are
 *  UTC-timestamp-prefixed, so lexical order IS chronological order) whose SQL
 *  DEFINES `constraintName`. `dir` is overridable so this is independently
 *  unit-testable against a throwaway temp directory (see the test below). */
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
    if (definesConstraint(sql, constraintName)) found = { path, sql }; // keep overwriting -> LATEST wins
  }
  if (!found) throw new Error(`No migration defines ${constraintName}`);
  return found;
}

/** Locate the CHECK body for an already-DEFINING migration file. Prefers the
 *  `ADD CONSTRAINT "name"` site (the widening idiom); falls back to the bare
 *  `CONSTRAINT "name"` site (the original CREATE-TABLE-inline style) when no
 *  ADD statement exists in the file. `lastIndexOf` on each so a same-file
 *  DROP-then-re-ADD (DROP does not match the ADD-prefixed search at all)
 *  still lands on the re-ADD, not an earlier stray mention.
 *
 *  MEASURED BUG, fixed here (guard-must-read-code): operates on
 *  `stripSqlComments(sql)`, not the raw file. The old `sql.indexOf(";",
 *  start)` terminator search read a `;` inside an in-CHECK `--` comment as
 *  the constraint's end and truncated the parse to zero triples --
 *  observed live when this migration's own authoring draft wrote
 *  `-- ... (this migration); 'Other' already moved ...` inside the CHECK
 *  body. Stripping comments from the WHOLE string before searching means
 *  both the marker search and the terminator search operate in the same
 *  (shifted) offset space, so no separate reconciliation is needed --
 *  the extracted body is used only for triple-parsing, never re-sliced
 *  against the original file. */
function locateConstraintBody(sql: string, constraintName: string): string {
  const stripped = stripSqlComments(sql);
  const addMarker = `ADD CONSTRAINT "${constraintName}"`;
  let start = stripped.lastIndexOf(addMarker);
  if (start === -1) {
    const inlineMarker = `CONSTRAINT "${constraintName}"`;
    start = stripped.lastIndexOf(inlineMarker);
  }
  expect(start, `${constraintName} body not found in a migration that DEFINES it`).toBeGreaterThan(-1);
  return stripped.slice(start, stripped.indexOf(";", start));
}

/** Parse a `CONSTRAINT "<name>" CHECK (... IN (('a','b','c'), ...))` triple list
 *  into an array of 3-tuples. */
function parseTripleCheck(sql: string, constraintName: string): string[][] {
  const body = locateConstraintBody(sql, constraintName);
  const tuples = [...body.matchAll(/\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/g)].map(
    (m) => [m[1], m[2], m[3]]
  );
  expect(tuples.length, `no triples parsed for ${constraintName}`).toBeGreaterThan(0);
  return tuples;
}

/** Parse a simple `CHECK ("col" IN ('a','b',...))` single-column vocabulary. */
function parseSimpleCheck(sql: string, constraintName: string): string[] {
  const body = locateConstraintBody(sql, constraintName);
  const inGroup = /\bIN\s*\(([^)]*)\)/.exec(body);
  expect(inGroup, `no IN (...) set found for ${constraintName}`).not.toBeNull();
  return Array.from(inGroup![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
}

describe("compliance catalog — LOCKSTEP with the DB CHECK constraints", () => {
  it("ComplianceDoc_catalog_check triples equal COMPLIANCE_CATALOG exactly (set equality, both directions)", () => {
    const { sql } = latestDefiningMigration("ComplianceDoc_catalog_check");
    const dbTriples = parseTripleCheck(sql, "ComplianceDoc_catalog_check").map((t) => t.join(":"));
    const catalogTriples = COMPLIANCE_CATALOG.map(
      (spec) => `${spec.subjectType}:${spec.category}:${spec.docClass}`
    );

    const missingFromDb = catalogTriples.filter((t) => !dbTriples.includes(t));
    const missingFromCatalog = dbTriples.filter((t) => !catalogTriples.includes(t));
    expect(missingFromDb, "catalog.ts declares a triple the DB CHECK does not allow").toEqual([]);
    expect(
      missingFromCatalog,
      "the DB CHECK allows a triple catalog.ts never declares"
    ).toEqual([]);
  });

  it("ComplianceDoc_subjectType_check equals COMPLIANCE_SUBJECT_TYPES", () => {
    const { sql } = latestDefiningMigration("ComplianceDoc_subjectType_check");
    const members = parseSimpleCheck(sql, "ComplianceDoc_subjectType_check");
    expect([...members].sort()).toEqual([...COMPLIANCE_SUBJECT_TYPES].sort());
  });

  it("every docClass in the DB CHECK is a COMPLIANCE_DOC_CLASSES member, and every member appears (C-24: no orphan class, no unreachable class)", () => {
    const { sql } = latestDefiningMigration("ComplianceDoc_catalog_check");
    const dbClasses = new Set(parseTripleCheck(sql, "ComplianceDoc_catalog_check").map((t) => t[2]));
    expect([...dbClasses].sort()).toEqual([...COMPLIANCE_DOC_CLASSES].sort());
  });

  it("ComplianceDocVersion_cdlClass_check equals CDL_CLASSES", () => {
    const { sql } = latestDefiningMigration("ComplianceDocVersion_cdlClass_check");
    const members = parseSimpleCheck(sql, "ComplianceDocVersion_cdlClass_check");
    expect([...members].sort()).toEqual([...CDL_CLASSES].sort());
  });

  it("ComplianceDocVersion_endorsements_check ARRAY[...] equals CDL_ENDORSEMENTS", () => {
    const { sql } = latestDefiningMigration("ComplianceDocVersion_endorsements_check");
    const body = locateConstraintBody(sql, "ComplianceDocVersion_endorsements_check");
    const arrayMatch = /ARRAY\[([^\]]*)\]/.exec(body);
    expect(arrayMatch, "no ARRAY[...] literal found").not.toBeNull();
    const members = Array.from(arrayMatch![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
    expect([...members].sort()).toEqual([...CDL_ENDORSEMENTS].sort());
  });

  it("a migration that only DROPs the constraint (no re-ADD) does not disturb resolution — 'mentions' requires DEFINING, not just naming (E4/L1-F5)", () => {
    // The exact L1-F5 falsification, but built entirely under mkdtempSync
    // (R2-4/F1): the earlier version of this test wrote the throwaway
    // DROP-only folder directly into the REAL prisma/migrations directory,
    // which means a crash between the write and the `finally` cleanup would
    // leave a live, later-dated DROP CONSTRAINT migration in the tree —
    // `migrate deploy` would apply it in prod. Instead: copy the REAL
    // defining migration's file into a temp dir under its own name (so
    // `locateConstraintBody`'s CREATE-TABLE-inline fallback still finds it
    // unmodified), add a later-dated throwaway DROP-only folder alongside
    // it, and resolve against the TEMP dir only — zero writes into the repo.
    const real = latestDefiningMigration("ComplianceDoc_catalog_check");
    const realFolderName = basename(dirname(real.path));
    const tmp = mkdtempSync(join(tmpdir(), "lockstep-e4-"));
    try {
      const realDir = join(tmp, realFolderName);
      mkdirSync(realDir);
      writeFileSync(join(realDir, "migration.sql"), real.sql);

      const throwawayDir = join(tmp, "29990101000000_e4_dropped_only_falsification");
      mkdirSync(throwawayDir);
      writeFileSync(
        join(throwawayDir, "migration.sql"),
        `ALTER TABLE "ComplianceDoc" DROP CONSTRAINT "ComplianceDoc_catalog_check";\n`
      );

      const resolved = latestDefiningMigration("ComplianceDoc_catalog_check", tmp);
      expect(resolved.path).toBe(join(realDir, "migration.sql"));
      // And the real lockstep parse still succeeds (stays green) despite the
      // throwaway DROP-only migration sorting after it.
      expect(() => parseTripleCheck(resolved.sql, "ComplianceDoc_catalog_check")).not.toThrow();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("latestDefiningMigration picks the LATER of two folders that both define the same constraint, not the first (R-2, replaces the old tautological sort-then-toEqual-sorted test)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "lockstep-r2-"));
    try {
      const earlyDir = join(tmp, "20200101000000_early");
      const lateDir = join(tmp, "20990101000000_late");
      mkdirSync(earlyDir);
      mkdirSync(lateDir);
      writeFileSync(
        join(earlyDir, "migration.sql"),
        `CONSTRAINT "Fixture_check"\n    CHECK (("a") IN ('early'));\n`
      );
      writeFileSync(
        join(lateDir, "migration.sql"),
        `CONSTRAINT "Fixture_check"\n    CHECK (("a") IN ('late'));\n`
      );
      const { path, sql } = latestDefiningMigration("Fixture_check", tmp);
      expect(path).toBe(join(lateDir, "migration.sql"));
      expect(sql).toContain("'late'");
      expect(sql).not.toContain("'early'");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("a ';' inside an in-CHECK-body comment does not truncate the parse (F6 / measured bug this migration's own authoring draft hit -- fixed by stripSqlComments)", () => {
    // The EXACT shape that broke 20260829160100's own authoring draft: a `--`
    // comment containing a literal semicolon sits between `CHECK (` and the
    // first triple. Before the fix, `locateConstraintBody`'s raw
    // `indexOf(";", start)` landed on THIS semicolon and `parseTripleCheck`
    // asserted "no triples parsed" (0, not >0) -- a hard failure, never a
    // silent wrong answer, but a failure this fixture reproduces on demand.
    const sql = `
ALTER TABLE public."Fixture"
  ADD CONSTRAINT "Fixture_ghost_check"
  CHECK (
    ("subjectType", "category", "docClass") IN (
      -- a stray semicolon right here; it must not end the constraint body
      ('Driver', 'X', 'Filing'),
      ('Driver', 'Y', 'Document')
    )
  );
`;
    const tuples = parseTripleCheck(sql, "Fixture_ghost_check");
    expect(tuples).toEqual([
      ["Driver", "X", "Filing"],
      ["Driver", "Y", "Document"],
    ]);
  });
});
