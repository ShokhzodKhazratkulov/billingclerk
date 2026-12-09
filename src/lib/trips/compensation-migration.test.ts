import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260821213000_trip_compensation_foundation/migration.sql"
  ),
  "utf8"
);
const executableSql = migration
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

describe("Trip compensation foundation migration", () => {
  it("is atomic and creates all three tenant tables", () => {
    expect(executableSql.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(executableSql.trimEnd().endsWith("COMMIT;")).toBe(true);
    for (const table of [
      "DriverCompensationPolicy",
      "TripCompensation",
      "TripCompensationLoad",
    ]) {
      expect(migration).toContain(`CREATE TABLE public."${table}"`);
      expect(migration).toContain(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
      expect(migration).toContain(`ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`);
    }
  });

  it("owns the void-and-reissue partial uniques", () => {
    expect(migration).toMatch(
      /"TripCompensation_active_trip_key"[\s\S]*WHERE "status" <> 'Voided'/
    );
    expect(migration).toMatch(
      /"TripCompensationLoad_active_load_key"[\s\S]*WHERE "voidedAt" IS NULL/
    );
    expect(migration).toMatch(
      /"DriverCompensationPolicy_active_scope_key"[\s\S]*WHERE "effectiveTo" IS NULL/
    );
  });

  it("keeps contribution signed while constraining every non-negative input", () => {
    expect(migration).toContain("\"grossBasisCents\" >= 0");
    expect(migration).toContain("\"driverPayCents\" >= 0");
    expect(migration).not.toMatch(/"contributionCents"\s*>=\s*0/);
    expect(migration).toContain("DriverCompensationPolicy_shape_check");
    expect(migration).toContain("TripCompensation_status_shape_check");
  });

  it("uses exact tenant policies and no environment-specific grant", () => {
    expect(migration.match(/CREATE POLICY tenant_isolation/g)).toHaveLength(3);
    expect(migration.match(/current_setting\('app\.current_org'::text, true\)/g)).toHaveLength(6);
    expect(executableSql).not.toMatch(/\bGRANT\b/i);
  });
});
