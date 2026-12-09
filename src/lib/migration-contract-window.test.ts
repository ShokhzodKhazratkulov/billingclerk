import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "./sql-comment-strip";

/**
 * C-65 prevention: "a contract migration (DROP COLUMN/TABLE) ships in the
 * same release as the client that stops selecting the object, and the
 * still-promoted build 500s for the build window" (docs/DEFECT_LOG.md,
 * heading "C-65 · A contract migration...", instance D-2026-0829-4).
 *
 * The mechanism: `next build` runs `prisma generate && migrate-deploy &&
 * next build` while the OLD bundle keeps serving (Vercel promotes the new
 * one only after the build finishes). The generated Prisma Client enumerates
 * every scalar column BY NAME in its default SELECT (`include` narrows
 * relations, never parent scalars), so if a migration DROPs a column/table
 * that the ALREADY-PROMOTED client still selects, every read through that
 * model 500s (P2022 42703 "column ... does not exist") for the whole window
 * between `migrate deploy` finishing and the new build being promoted —
 * proven live for this exact case (D-2026-0829-4): two independent review
 * lenses generated main's (647b6ecf) client and ran it read-only against a
 * migrated prod fork, reproducing P2022 on `driver.findFirst()`/`findMany()`
 * and `load.findFirst({include:{driver:true}})`, and named 8 bare call
 * sites on main that would 500 in production (src/app/api/drivers/
 * route.ts:41,:78,:201, src/app/api/loads/route.ts:282,
 * src/lib/loads/assign-driver.ts:160, src/lib/loads/create.ts:281,
 * src/lib/qbo/bill-sync.ts:209, src/lib/qbo/class-sync.ts:133).
 *
 * The fix is EXPAND/CONTRACT in two releases: release N marks the field
 * `@ignore` / model `@@ignore` in `prisma/schema.prisma` with NO migration
 * (the client stops selecting it while the DB still has it); release N+1
 * (a LATER PR) ships the DROP migration.
 *
 * TWO REFS, not one (P2 fix). "What the currently-promoted client looks
 * like" is NOT `origin/main` alone: production builds from a RELEASE
 * branch, not main (`docs/ENGINEERING_STANDARDS.md`, "Database /
 * migrations" — main is merged INTO the release branch, and main can run
 * ahead of production between a merge and a promotion). A release-N+1 PR
 * could merge to main clean while the
 * release branch — what Vercel is actually building — still serves the
 * pre-`@ignore` client, reproducing the exact P1 this guard exists to catch.
 * So this test checks BOTH `origin/main` and `origin/<PRODUCTION_DEPLOY_
 * BRANCH>`, and a DROP is a violation if EITHER schema still selects the
 * target un-ignored. If EITHER ref cannot be resolved, this test FAILS
 * (never skips, C-35, docs/DEFECT_LOG.md heading "C-35 · A test file that
 * cannot be PARSED reports as a failure with zero tests, and still merges"
 * — the adjacent failure mode of a check that quietly does nothing), naming
 * the exact constant to update.
 */
const REPO_ROOT = join(__dirname, "..", "..");
const MIGRATIONS_DIR = join(REPO_ROOT, "prisma/migrations");

/**
 * The branch Vercel currently builds PRODUCTION from — NOT necessarily
 * `main` (see `docs/ENGINEERING_STANDARDS.md`, "Database / migrations":
 * release N+1 may not merge until release N is PROMOTED TO PRODUCTION —
 * the release branch — not merely merged to `main`). UPDATE THIS
 * CONSTANT the day the production deploy source branch changes; a stale
 * value here makes the guard check the WRONG ref, which is worse than an
 * obvious failure, so `resolveRefState` below throws (never silently
 * degrades) if this branch cannot be resolved, naming this exact constant
 * in the error.
 */
const PRODUCTION_DEPLOY_BRANCH = "release/mobile-pti-push-20260812";

/** The two refs whose schema must NOT still select a target this branch's
 *  unshipped migrations drop. Order is display-order only; both are always
 *  checked (P2: main running ahead of a not-yet-promoted release branch is
 *  exactly the gap a main-only check misses). */
const CHECK_REFS = ["origin/main", `origin/${PRODUCTION_DEPLOY_BRANCH}`] as const;

interface ContractViolationCheck {
  kind: "column" | "table";
  table: string;
  column?: string;
  folder: string;
}

/** Every `ALTER TABLE ... DROP COLUMN "<col>"`, `ALTER TABLE ... RENAME
 *  COLUMN "<old>" TO "<new>"`, and `DROP TABLE "<Table>"` statement in a
 *  (comment-stripped) migration.sql. Splits on `;` after stripping comments
 *  -- the same simplification `compliance-catalog-lockstep.test.ts` makes
 *  (a migration's DDL statements do not themselves contain semicolons once
 *  comments and string literals -- see `stripSqlComments` -- are accounted
 *  for; a `DO $$ ... $$` PL/pgSQL block's INTERNAL semicolons still split
 *  it into fragments, which is why the DROP TABLE search below is not
 *  anchored to a fragment's start -- see the fixture for the exact shape). */
function findContractStatements(sql: string, folder: string): ContractViolationCheck[] {
  const stripped = stripSqlComments(sql);
  const statements = stripped.split(";");
  const found: ContractViolationCheck[] = [];
  for (const stmt of statements) {
    // `public.` is OPTIONAL — `prisma migrate dev`-generated files write
    // `ALTER TABLE "X" DROP COLUMN "y"` unqualified (the connection's
    // search_path resolves it); the house migrations happen to write
    // `public."X"` but nothing enforces that. Measured: every DROP COLUMN
    // statement in this repo's shipped migration history (3 sites, all in
    // `-- Rollback:` comments) is unqualified and non-`ONLY` today.
    // `ONLY` is also optional — Postgres emits it on a partitioned/inherited
    // parent; this repo's migration history has 53 `ALTER TABLE ONLY`
    // statements, but none of them are DROP COLUMN (they're FK/constraint
    // ALTERs) — no DROP COLUMN in `ONLY` form exists here today, but a
    // future migration tool or hand-written statement could emit one.
    // Measured, not assumed: a fixture per omitted-clause combination is
    // pinned below.
    const alterMatch = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.\s*)?"([^"]+)"/i.exec(stmt);
    if (alterMatch) {
      const table = alterMatch[1];
      // A SINGLE ALTER TABLE statement can carry MULTIPLE `DROP COLUMN`
      // clauses (`ALTER TABLE "T" DROP COLUMN "a", DROP COLUMN "b"`) --
      // matchAll, never a single `.exec`, so the second (third, ...) column
      // is never silently missed.
      const dropColumnRe = /DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"([^"]+)"/gi;
      for (const m of stmt.matchAll(dropColumnRe)) {
        found.push({ kind: "column", table, column: m[1], folder });
      }
      // RENAME COLUMN "old" TO "new" -- the promoted client's SELECT still
      // names the OLD column; the instant the rename lands the column no
      // longer exists under that name, which 42703s exactly like a DROP.
      const renameRe = /RENAME\s+COLUMN\s+"([^"]+)"\s+TO\s+"[^"]+"/gi;
      for (const m of stmt.matchAll(renameRe)) {
        found.push({ kind: "column", table, column: m[1], folder });
      }
      continue; // an ALTER TABLE statement is never also a DROP TABLE statement.
    }
    // NOT anchored to the fragment start (measured requirement): a `DO $$
    // ... EXECUTE 'DROP TABLE public."X"'; END $$;` block's internal `;`
    // after the EXECUTE'd string splits this migration into fragments whose
    // FIRST token is `DO $$` or `BEGIN`, not `DROP TABLE` -- the DROP TABLE
    // text itself sits later in the fragment (inside the dynamic-SQL string
    // literal, which stripSqlComments deliberately does not touch).
    const tableMatch = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.\s*)?"([^"]+)"/i.exec(stmt);
    if (tableMatch) {
      found.push({ kind: "table", table: tableMatch[1], folder });
    }
  }
  return found;
}

/** True when `schema` still selects field `column` on `model` -- i.e. the
 *  field exists in the model body and does NOT carry `@ignore`. Returns
 *  false (safe) when the field is absent entirely, matching the release-2
 *  state after the schema edit that follows the DROP. Model-body extraction
 *  is a simple "next line that is exactly `}`" scan, matching this repo's
 *  Prisma formatting convention (no nested `{}` inside a model body --
 *  `@@index([...])` etc. use `[]`). */
function clientStillSelectsField(schema: string, model: string, column: string): boolean {
  const modelRe = new RegExp(`(?:^|\\n)model\\s+${model}\\s*\\{`);
  const modelStart = modelRe.exec(schema);
  if (!modelStart) return false; // model itself absent -> safe.
  const bodyStart = modelStart.index + modelStart[0].length;
  const closeIdx = schema.indexOf("\n}", bodyStart);
  const body = closeIdx === -1 ? schema.slice(bodyStart) : schema.slice(bodyStart, closeIdx);
  const lines = body.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("//") || trimmed.startsWith("///")) continue;
    const firstToken = trimmed.split(/\s+/)[0];
    if (firstToken === column) {
      return !/@ignore\b/.test(trimmed);
    }
  }
  return false; // field not found in body -> already removed -> safe.
}

/** True when `schema` still exposes model `model` to the client -- present
 *  and not `@@ignore`d. Absent entirely is safe (release-2 state). */
function clientStillSelectsModel(schema: string, model: string): boolean {
  const modelRe = new RegExp(`(?:^|\\n)model\\s+${model}\\s*\\{`);
  const modelStart = modelRe.exec(schema);
  if (!modelStart) return false; // model absent -> safe.
  const bodyStart = modelStart.index + modelStart[0].length;
  const closeIdx = schema.indexOf("\n}", bodyStart);
  const body = closeIdx === -1 ? schema.slice(bodyStart) : schema.slice(bodyStart, closeIdx);
  return !/@@ignore\b/.test(body);
}

/** Resolve one ref's migration-folder set AND its schema.prisma text in one
 *  shot. Throws (never returns a degraded/partial result) if either git call
 *  fails, naming `PRODUCTION_DEPLOY_BRANCH` in the message when the failing
 *  ref is that constant, so a stale branch name is a loud, actionable error
 *  rather than a silently-skipped check. */
function resolveRefState(ref: string): { migrationFolders: Set<string>; schema: string } {
  try {
    const foldersOut = execFileSync("git", ["ls-tree", "--name-only", `${ref}:prisma/migrations`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const schema = execFileSync("git", ["show", `${ref}:prisma/schema.prisma`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    return { migrationFolders: new Set(foldersOut.split("\n").filter(Boolean)), schema };
  } catch (error) {
    const isProdRef = ref.includes(PRODUCTION_DEPLOY_BRANCH);
    throw new Error(
      `migration-contract-window.test.ts: could not resolve ${ref} -- ` +
        (isProdRef
          ? `PRODUCTION_DEPLOY_BRANCH is set to "${PRODUCTION_DEPLOY_BRANCH}" at the top of this file; ` +
            `if that is no longer the branch Vercel builds production from, update the constant to the ` +
            `correct one and \`git fetch origin <that branch>\`. `
          : `run \`git fetch origin main\`. `) +
        `Never silently skipped (C-35). Underlying error: ${(error as Error).message}`
    );
  }
}

/** Folders present locally under prisma/migrations but NOT on `origin/main`
 *  -- the unshipped migrations THIS branch is proposing (main is the merge
 *  target and therefore defines "new in this PR"; the production-branch ref
 *  is consulted separately, for its SCHEMA only, in the violation check
 *  below — a migration folder can legitimately be new on the release branch
 *  too without changing what counts as "unshipped" here). */
function unshippedMigrationFolders(mainFolders: Set<string>): string[] {
  const localFolders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return localFolders.filter((name) => !mainFolders.has(name));
}

/** True when ANY of `schemas` still selects the target of `stmt` un-ignored
 *  -- the actual violation predicate, factored out of the integration test
 *  so it is directly unit-testable with string fixtures and no git call
 *  (P2 fixture below: main has @ignore'd it, the release branch has not). */
function isContractViolation(stmt: ContractViolationCheck, schemas: readonly string[]): boolean {
  return schemas.some((schema) =>
    stmt.kind === "column"
      ? clientStillSelectsField(schema, stmt.table, stmt.column!)
      : clientStillSelectsModel(schema, stmt.table)
  );
}

describe("migration contract window (C-65 prevention)", () => {
  it("both CHECK_REFS resolve — this test fails loudly, never skips, if either cannot (C-35)", () => {
    for (const ref of CHECK_REFS) {
      expect(() => resolveRefState(ref), ref).not.toThrow();
    }
  });

  it("no unshipped migration DROPs a column/table that EITHER origin/main's OR the production deploy branch's schema still selects un-ignored", () => {
    const refStates = CHECK_REFS.map((ref) => ({ ref, ...resolveRefState(ref) }));
    const mainState = refStates.find((s) => s.ref === "origin/main")!;
    const schemas = refStates.map((s) => s.schema);
    const unshipped = unshippedMigrationFolders(mainState.migrationFolders);

    const violations: string[] = [];
    for (const folder of unshipped) {
      const sqlPath = join(MIGRATIONS_DIR, folder, "migration.sql");
      let sql: string;
      try {
        sql = readFileSync(sqlPath, "utf8");
      } catch {
        continue; // no migration.sql (shouldn't happen for a real folder) — nothing to scan.
      }
      for (const stmt of findContractStatements(sql, folder)) {
        if (!isContractViolation(stmt, schemas)) continue;
        violations.push(
          stmt.kind === "column"
            ? `${folder}: DROP/RENAME COLUMN "${stmt.column}" on "${stmt.table}", but a checked ref's ` +
              `schema (${CHECK_REFS.join(" or ")}) still selects it (no @ignore) -- ship an ` +
              `@ignore-only release first (C-65).`
            : `${folder}: DROP TABLE "${stmt.table}", but a checked ref's schema (${CHECK_REFS.join(" or ")}) ` +
              `still selects that model (no @@ignore) -- ship an @@ignore-only release first (C-65).`
        );
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  describe("pure-function falsification (mkdtemp-free — string fixtures only, no repo writes)", () => {
    it("findContractStatements finds a DROP COLUMN inside a comment-stripped migration", () => {
      const sql = `
-- header comment with a stray ; in it
BEGIN;
ALTER TABLE public."Driver" DROP COLUMN "licenseExpiration";
COMMIT;
`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" }]);
    });

    it("findContractStatements finds a DROP TABLE", () => {
      const sql = `BEGIN;\nDROP TABLE public."DriverDocument";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "table", table: "DriverDocument", folder: "fixture" }]);
    });

    it("findContractStatements finds a DROP COLUMN IF EXISTS — the defensive idiom must not evade the guard", () => {
      const sql = `BEGIN;\nALTER TABLE public."Driver" DROP COLUMN IF EXISTS "licenseExpiration";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" }]);
    });

    it("findContractStatements finds a DROP TABLE IF EXISTS", () => {
      const sql = `BEGIN;\nDROP TABLE IF EXISTS public."DriverDocument";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "table", table: "DriverDocument", folder: "fixture" }]);
    });

    it("findContractStatements finds an UNQUALIFIED DROP COLUMN — the exact `prisma migrate dev` output shape, measured (P1: the qualified-only regex evaded this)", () => {
      const sql = `BEGIN;\nALTER TABLE "Driver" DROP COLUMN "licenseExpiration";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" }]);
    });

    it("findContractStatements finds ALTER TABLE ONLY public.\"X\" DROP COLUMN — Postgres's partitioned/inherited-parent form; this repo's history has 53 ALTER TABLE ONLY statements but none are DROP COLUMN, so this fixture covers a form measured as unused, not observed", () => {
      const sql = `BEGIN;\nALTER TABLE ONLY public."Driver" DROP COLUMN "licenseExpiration";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" }]);
    });

    it("findContractStatements finds an UNQUALIFIED DROP TABLE", () => {
      const sql = `BEGIN;\nDROP TABLE "DriverDocument";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "table", table: "DriverDocument", folder: "fixture" }]);
    });

    it("findContractStatements finds EVERY column in a multi-column DROP COLUMN statement — a single `.exec` would silently miss the second (Fable re-review P1)", () => {
      const sql = `BEGIN;\nALTER TABLE "Driver" DROP COLUMN "licenseExpiration", DROP COLUMN "truckNumber";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([
        { kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" },
        { kind: "column", table: "Driver", column: "truckNumber", folder: "fixture" },
      ]);
    });

    it("findContractStatements treats RENAME COLUMN as a contract statement on the OLD name — the promoted client's SELECT still names it, and 42703s the instant it's renamed", () => {
      const sql = `BEGIN;\nALTER TABLE "Driver" RENAME COLUMN "licenseExpiration" TO "licenseExpiresOn";\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" }]);
    });

    it("findContractStatements finds a DROP TABLE inside a DO $$ ... EXECUTE ... $$ block — not anchored to the fragment start, because the block's own internal ';' after EXECUTE splits it into fragments that do not begin with DROP TABLE", () => {
      const sql = `BEGIN;\nDO $$\nBEGIN\n  EXECUTE 'DROP TABLE public."DriverDocument"';\nEND\n$$;\nCOMMIT;\n`;
      const found = findContractStatements(sql, "fixture");
      expect(found).toEqual([{ kind: "table", table: "DriverDocument", folder: "fixture" }]);
    });

    it("clientStillSelectsField: true when the field exists WITHOUT @ignore — the violation shape", () => {
      const schema = `model Driver {\n  id String @id\n  licenseExpiration DateTime?\n}\n`;
      expect(clientStillSelectsField(schema, "Driver", "licenseExpiration")).toBe(true);
    });

    it("clientStillSelectsField: false when the field carries @ignore — the safe (release-N) shape", () => {
      const schema = `model Driver {\n  id String @id\n  licenseExpiration DateTime? @ignore\n}\n`;
      expect(clientStillSelectsField(schema, "Driver", "licenseExpiration")).toBe(false);
    });

    it("clientStillSelectsField: false when the field is entirely absent — the safe (release-N+1, post-drop) shape", () => {
      const schema = `model Driver {\n  id String @id\n}\n`;
      expect(clientStillSelectsField(schema, "Driver", "licenseExpiration")).toBe(false);
    });

    it("clientStillSelectsModel: true when the model exists WITHOUT @@ignore", () => {
      const schema = `model DriverDocument {\n  id String @id\n}\n`;
      expect(clientStillSelectsModel(schema, "DriverDocument")).toBe(true);
    });

    it("clientStillSelectsModel: false when the model carries @@ignore", () => {
      const schema = `model DriverDocument {\n  id String @id\n  @@ignore\n}\n`;
      expect(clientStillSelectsModel(schema, "DriverDocument")).toBe(false);
    });

    it("FALSIFICATION: the real guard function would flag a same-release DROP against an un-ignored field — proves the check is not vacuous", () => {
      // Simulates exactly the shape the panel caught pre-merge: BOTH checked
      // refs still have the field un-ignored, and an unshipped migration
      // drops the column in the same breath.
      const mainSchema = `model Driver {\n  id String @id\n  licenseExpiration DateTime?\n}\n`;
      const releaseSchema = mainSchema;
      const migrationSql = `BEGIN;\nALTER TABLE public."Driver" DROP COLUMN "licenseExpiration";\nCOMMIT;\n`;
      const statements = findContractStatements(migrationSql, "20260829160000_fixture");
      const violations = statements
        .filter((s) => isContractViolation(s, [mainSchema, releaseSchema]))
        .map((s) => `${s.folder}: DROP COLUMN "${s.column}" on "${s.table}" while a checked ref still selects it`);
      expect(violations).toEqual([
        '20260829160000_fixture: DROP COLUMN "licenseExpiration" on "Driver" while a checked ref still selects it',
      ]);
    });

    it("isContractViolation: true when ONLY the release branch still selects it un-ignored — main merged the @ignore but the release branch has not been promoted yet (P2, MEASURED gap the main-only check missed)", () => {
      const mainSchema = `model Driver {\n  id String @id\n  licenseExpiration DateTime? @ignore\n}\n`;
      const releaseSchema = `model Driver {\n  id String @id\n  licenseExpiration DateTime?\n}\n`;
      const stmt: ContractViolationCheck = { kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" };
      expect(isContractViolation(stmt, [mainSchema, releaseSchema])).toBe(true);
    });

    it("isContractViolation: false only when BOTH main and the release branch have @ignore/@@ignore'd the target", () => {
      const mainSchema = `model Driver {\n  id String @id\n  licenseExpiration DateTime? @ignore\n}\n`;
      const releaseSchema = `model Driver {\n  id String @id\n  licenseExpiration DateTime? @ignore\n}\n`;
      const stmt: ContractViolationCheck = { kind: "column", table: "Driver", column: "licenseExpiration", folder: "fixture" };
      expect(isContractViolation(stmt, [mainSchema, releaseSchema])).toBe(false);
    });
  });
});
