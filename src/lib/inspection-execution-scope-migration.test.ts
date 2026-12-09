import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(
  process.cwd(),
  "prisma/migrations/20260823230000_inspection_execution_scope/migration.sql"
);

describe("inspection execution-scope migration", () => {
  it("ships all token and signed-evidence columns in one transaction", () => {
    const sql = readFileSync(migrationPath, "utf8").trim();
    expect(sql).toMatch(/^--[\s\S]*\nBEGIN;/);
    expect(sql).toMatch(/COMMIT;$/);
    expect(sql).toContain('"InspectionToken"');
    expect(sql).toContain('"executionScope" JSONB');
    expect(sql).toContain('"pickupExecutionScope" JSONB');
    expect(sql).toContain('"deliveryExecutionScope" JSONB');
    expect(sql).toContain('"CodCollection"');
    expect(sql).toContain('"tripId" TEXT');
    expect(sql).toContain('"stopId" TEXT');
    expect(sql).toContain('"movementId" TEXT');
    expect(sql).toContain('"CodCollection_trip_scope_complete_check"');
  });
});
