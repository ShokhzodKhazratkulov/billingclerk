import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260804010000_mcp_phase1_propose_dedupe/migration.sql"
  ),
  "utf8"
);

/**
 * The statements PostgreSQL will actually run. The rationale comments in this migration
 * deliberately NAME the idioms it must not use ("NULLS NOT DISTINCT", "CONCURRENTLY"), so
 * a whole-file `not.toContain` would fail on its own documentation — and, worse, would
 * pass once someone deleted the explanation. Assert against the executable SQL.
 * No string literal in this file contains `--`, so stripping to end-of-line is safe.
 */
const executable = migration
  .replace(/--.*$/gm, "")
  .split("\n")
  .filter((line) => line.trim().length > 0)
  .join("\n");

const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");

/**
 * R11 RENAMED THE MODEL to `AgentActionArchive` (owner ruling D9, archive by
 * rename). This file's own "guard the guard" case is what caught it — it asserts
 * the regex actually matched, so the rename surfaced as a loud failure instead
 * of every schema assertion below silently passing against an empty string.
 * That is the guard working exactly as its comment promises.
 *
 * The assertions themselves still MATTER after the rename, and are deliberately
 * kept rather than deleted: the MCP propose path's partial unique and its
 * `dedupeKey` column travelled onto the archive with the table, and this is the
 * file that would notice if a later "cleanup" dropped them from a table nobody
 * writes to any more. The rows are money-decision history (D8) and the index is
 * part of what makes them interpretable.
 */
const agentActionModel =
  /\nmodel AgentActionArchive \{\n([\s\S]*?)\n\}\n/.exec(schema)?.[1] ?? "";

/** Model comments, with `//` markers and line wrapping collapsed, so an assertion about
 *  the documented rationale is not defeated by where the line happened to wrap. */
const agentActionModelProse = agentActionModel
  .replace(/^\s*\/\/\s?/gm, " ")
  .replace(/\s+/g, " ");

describe("MCP Phase 1 propose-dedupe migration", () => {
  it("locates the AgentAction model it is asserting about", () => {
    // Guard the guard: a renamed model would otherwise make every schema assertion below
    // pass vacuously against an empty string.
    expect(agentActionModel).toMatch(
      /^\s*status\s+String\s+@default\("Proposed"\)\s*$/m
    );
  });

  it("applies the column and its index atomically", () => {
    // Prisma does not wrap a migration file in a transaction. A committed ADD COLUMN with
    // a failed CREATE INDEX would leave the key writable and unenforced.
    expect(migration).toContain("\nBEGIN;\n");
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(executable.indexOf("BEGIN;")).toBeLessThan(executable.indexOf("ALTER TABLE"));
    expect(executable.indexOf("CREATE UNIQUE INDEX")).toBeLessThan(
      executable.lastIndexOf("COMMIT;")
    );
  });

  it("adds dedupeKey as a NULLABLE text column with no default", () => {
    // Nullable is load-bearing: the three shipped agents never write it, and the index
    // predicate excludes their 505 existing rows only because the value stays NULL.
    expect(executable).toContain('ALTER TABLE "AgentAction" ADD COLUMN "dedupeKey" TEXT;');
    expect(executable).not.toMatch(/ADD COLUMN "dedupeKey" TEXT[^;]*NOT NULL/);
    expect(executable).not.toMatch(/ADD COLUMN "dedupeKey" TEXT[^;]*DEFAULT/);
  });

  it("creates the partial unique with the exact predicate, orgId leading", () => {
    expect(executable).toMatch(
      /CREATE UNIQUE INDEX "AgentAction_open_dedupe_unique"\s*\n\s*ON "AgentAction"\("orgId", "agent", "dedupeKey"\)\s*\n\s*WHERE "dedupeKey" IS NOT NULL AND "status" = 'Proposed';/
    );
  });

  it("does NOT use NULLS NOT DISTINCT, and says why", () => {
    // The PaymentEvidence_identity_unique idiom (20260711230000) makes NULL = NULL for
    // uniqueness, which would collapse every legacy NULL row of an agent in an org into
    // ONE slot and break the second Proposed insert of every existing agent.
    expect(executable).not.toContain("NULLS NOT DISTINCT");
    expect(migration).toContain("NULLS NOT DISTINCT");
  });

  it("does NOT create the index CONCURRENTLY, and says why", () => {
    // CONCURRENTLY cannot run inside a transaction block; it would abort the migration.
    expect(executable).not.toContain("CONCURRENTLY");
    expect(migration).toContain("CONCURRENTLY");
  });

  it("touches nothing but AgentAction, and drops nothing", () => {
    expect(executable).not.toMatch(/\bDROP\b/);
    const tables = [
      ...executable.matchAll(/(?:ALTER TABLE|ON) "(\w+)"/g),
    ].map((match) => match[1]);
    expect(tables.length).toBeGreaterThan(0);
    expect(new Set(tables)).toEqual(new Set(["AgentAction"]));
  });

  it("declares the column on the Prisma model as optional", () => {
    expect(agentActionModel).toMatch(/^\s*dedupeKey\s+String\?\s*$/m);
  });

  it("keeps the uniqueness OUT of Prisma — a full @@unique would reintroduce the defect", () => {
    // Prisma's @@unique cannot express a WHERE clause, so declaring one here would emit a
    // FULL unique index: a proposal dismissed weeks ago would permanently occupy the slot
    // and silently swallow a legitimate re-proposal (C-1).
    expect(agentActionModel).not.toMatch(/@@unique\([^)]*dedupeKey/);
    expect(agentActionModel).not.toMatch(/dedupeKey\s+String\?\s+@unique/);
  });

  it("documents the hand-written index and its non-negotiable parts on the model", () => {
    expect(agentActionModelProse).toContain('"AgentAction_open_dedupe_unique"');
    expect(agentActionModelProse).toContain(
      `WHERE "dedupeKey" IS NOT NULL AND "status" = 'Proposed'`
    );
    expect(agentActionModelProse).toContain("NULLS NOT DISTINCT is deliberately absent");
    expect(agentActionModelProse).toContain(
      "20260804010000_mcp_phase1_propose_dedupe"
    );
  });
});
