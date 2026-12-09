import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const raw = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260814190000_condition_photo_links/migration.sql"
  ),
  "utf8"
);

/** Executable statements only. A guard that a COMMENT can satisfy — or break —
 *  is not measuring the migration; this file's own prose mentions both GRANT
 *  and SET NULL while the DDL must contain neither. */
const sql = raw
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");

/** Whitespace-insensitive view, so re-indenting the DDL cannot fail a test. */
const flat = sql.replace(/\s+/g, " ");

describe("condition capture link migration", () => {
  it("adds both nullable link columns", () => {
    expect(sql).toContain('ALTER TABLE "InspectionDamage" ADD COLUMN "anchorPhotoId" TEXT');
    expect(sql).toContain('ALTER TABLE "InspectionPhoto" ADD COLUMN "damageId" TEXT');
    // Nullable and additive: no NOT NULL, no DEFAULT, no backfill. Every
    // existing row keeps its meaning.
    expect(sql).not.toMatch(/ADD COLUMN "(anchorPhotoId|damageId)" TEXT NOT NULL/);
  });

  it("creates the same-tenant unique targets the composite FKs reference", () => {
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "InspectionPhoto_orgId_id_key" ON "InspectionPhoto"("orgId", "id")'
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "InspectionDamage_orgId_id_key" ON "InspectionDamage"("orgId", "id")'
    );
  });

  it("actually ships the foreign keys, not just the indexes", () => {
    // Two unique indexes on (orgId, id) constrain the PARENT and enforce
    // nothing at all about the child columns. A migration whose comment claims
    // same-tenant referential integrity while shipping no ADD CONSTRAINT leaves
    // the DB with no FK in either direction and drifts from schema.prisma.
    expect(flat).toContain(
      'ADD CONSTRAINT "InspectionDamage_orgId_anchorPhotoId_fkey" FOREIGN KEY ("orgId", "anchorPhotoId") REFERENCES "InspectionPhoto"("orgId", "id")'
    );
    expect(flat).toContain(
      'ADD CONSTRAINT "InspectionPhoto_orgId_damageId_fkey" FOREIGN KEY ("orgId", "damageId") REFERENCES "InspectionDamage"("orgId", "id")'
    );
  });

  it("never uses ON DELETE SET NULL on a composite FK whose first column is NOT NULL", () => {
    // Postgres SET NULL nulls EVERY column of the foreign key. On (orgId, X)
    // that means orgId too, and orgId is NOT NULL on both tables — measured on
    // PG16 against this exact DDL:
    //   ERROR: null value in column "orgId" ... violates not-null constraint
    // Prisma emits only a warning for that shape, so tsc/vitest/prisma generate
    // all stay green while every delete on the parent 500s.
    expect(sql).not.toMatch(/SET\s+NULL/i);
    expect(sql.match(/ON DELETE NO ACTION/g)).toHaveLength(2);
  });

  it("carries no GRANT", () => {
    // ALTER DEFAULT PRIVILEGES already covers rls_app, and an explicit grant
    // breaks `prisma migrate dev`'s shadow database, which has no such role.
    expect(sql).not.toMatch(/\bGRANT\b/i);
  });

  it("indexes both link columns per tenant", () => {
    expect(sql).toContain('CREATE INDEX "InspectionDamage_orgId_anchorPhotoId_idx"');
    expect(sql).toContain('CREATE INDEX "InspectionPhoto_orgId_damageId_idx"');
  });
});
