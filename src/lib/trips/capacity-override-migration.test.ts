import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260825120000_trip_capacity_override_pin/migration.sql"
  ),
  "utf8"
);
const executableSql = migration
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

describe("Trip capacity-override pin migration", () => {
  it("is atomic", () => {
    expect(executableSql.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(executableSql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("adds the override trio to the already-isolated Trip table", () => {
    for (const column of [
      "capacityOverrideReason",
      "capacityOverrideRole",
      "capacityOverridePlanDigest",
    ]) {
      expect(executableSql).toContain(`ADD COLUMN "${column}" TEXT`);
    }
    // Column-only change: Trip already carries tenant_isolation + FORCE RLS, and
    // re-declaring a policy here would fail on an existing name.
    expect(executableSql).not.toContain("ROW LEVEL SECURITY");
    expect(executableSql).not.toContain("CREATE POLICY");
  });

  it("refuses a partial override trio in the database, not only in TypeScript", () => {
    expect(executableSql).toContain("Trip_capacity_override_complete_check");
    expect(executableSql).toMatch(
      /"capacityOverrideReason" IS NULL[\s\S]*"capacityOverridePlanDigest" IS NULL/
    );
    expect(executableSql).toMatch(
      /"capacityOverrideReason" IS NOT NULL[\s\S]*"capacityOverridePlanDigest" IS NOT NULL/
    );
  });

  it("lets a never-confirmed Trip compensation be voided without inventing confirmedAt", () => {
    expect(executableSql).toContain(
      'DROP CONSTRAINT "TripCompensation_status_shape_check"'
    );
    expect(executableSql).toContain(
      `("status" = 'Voided' AND "voidedAt" IS NOT NULL)`
    );
    // Confirmed still demands its timestamp; only the Voided arm was relaxed.
    expect(executableSql).toContain(
      `("status" = 'Confirmed' AND "confirmedAt" IS NOT NULL AND "voidedAt" IS NULL)`
    );
    expect(executableSql).toContain(
      `("status" = 'Draft' AND "confirmedAt" IS NULL AND "voidedAt" IS NULL)`
    );
  });
});
