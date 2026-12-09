import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260824160000_user_org_driver_identity/migration.sql"
  ),
  "utf8"
);

describe("tenant-scoped member driver identity migration", () => {
  it("is atomic and only backfills unique active same-org email matches", () => {
    expect(migration).toContain("BEGIN;");
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(migration).toContain('d."orgId" = uo."orgId"');
    expect(migration).toContain("d.status = 'Active'");
    expect(migration.match(/HAVING count\(\*\) = 1/g)).toHaveLength(2);
  });

  it("pins membership and invitation links to the same tenant", () => {
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "driverId")\n  REFERENCES public."Driver"("orgId", id)'
    );
    expect(migration).toContain('"UserOrganization_orgId_driverId_key"');
    expect(migration).toContain('"Invitation_pending_orgId_driverId_key"');
    expect(migration).toContain('CHECK ("driverId" IS NULL OR role = \'driver\')');
  });
});
