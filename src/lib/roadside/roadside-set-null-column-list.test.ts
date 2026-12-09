import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";

/**
 * C-28 (docs/DEFECT_LOG.md heading "C-28 · A referential action the schema
 * language cannot express ships as a WARNING"): the roadside migration's
 * tripId/loadId FKs must use PostgreSQL 15's COLUMN-LIST `ON DELETE SET NULL
 * ("tripId")`. A bare `ON DELETE SET NULL` on a composite (orgId, x) key
 * nulls EVERY column of the key, orgId included, and raises 23502 the first
 * time a Trip/Load is deleted. Prisma emits the bare form, so a builder who
 * lets `prisma migrate dev` regenerate this SQL reintroduces the defect —
 * this test parses THE FILE (the plan's own B-1 rule).
 *
 * Comment-stripped (C-62): the migration's header prose spells the bare
 * form inside a `--` comment on purpose, to explain why it is wrong.
 *
 * Falsified by deleting `("tripId")` from the migration → red; writing
 * `SET NULL ON UPDATE` inside a `--` comment → stays green.
 */
const MIGRATION = join(process.cwd(), "prisma/migrations/20260830110000_roadside_register/migration.sql");

function count(haystack: string, re: RegExp): number {
  return (haystack.match(re) ?? []).length;
}

describe("roadside migration — column-list SET NULL (C-28)", () => {
  const sql = stripSqlComments(readFileSync(MIGRATION, "utf8"));

  it('ON DELETE SET NULL ("tripId") and ("loadId") each appear exactly once', () => {
    expect(count(sql, /ON DELETE SET NULL \("tripId"\)/g)).toBe(1);
    expect(count(sql, /ON DELETE SET NULL \("loadId"\)/g)).toBe(1);
  });

  it("the BARE composite form (SET NULL directly followed by ON UPDATE) appears ZERO times", () => {
    expect(count(sql, /SET NULL\s+ON UPDATE/g)).toBe(0);
  });

  it("exactly four RESTRICT (driver, coDriver, truck, trailer) and exactly three CASCADE (two orgId, one inspectionId)", () => {
    expect(count(sql, /ON DELETE RESTRICT/g)).toBe(4);
    expect(count(sql, /ON DELETE CASCADE/g)).toBe(3);
  });

  it("the raw file DOES carry the bare form in prose — proving the comment strip is load-bearing, not decorative", () => {
    const raw = readFileSync(MIGRATION, "utf8");
    expect(raw).toMatch(/`ON DELETE SET NULL`/);
  });
});
