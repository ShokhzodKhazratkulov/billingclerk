import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "prisma/migrations/20260727233000_mobile_operations_phase6/migration.sql",
  "utf8"
);

const tenantTables = [
  "OperationsConversation",
  "OperationsMessage",
  "MobileDevice",
  "DriverLocationShare",
  "LoadException",
] as const;

describe("Phase 6 operations migration", () => {
  it.each(tenantTables)("enforces the full RLS trio on %s", (table) => {
    expect(migration).toContain(
      `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`
    );
    expect(migration).toContain(
      `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`
    );
    expect(migration).toContain(
      `CREATE POLICY tenant_isolation ON "${table}"`
    );
  });

  it("keeps nullable idempotency keys unique only when present", () => {
    expect(migration).toMatch(
      /OperationsMessage_orgId_clientMutationId_key[\s\S]+WHERE "clientMutationId" IS NOT NULL/
    );
    expect(migration).toMatch(
      /LoadException_orgId_clientMutationId_key[\s\S]+WHERE "clientMutationId" IS NOT NULL/
    );
  });

  it("allows only one active consent session per driver and load", () => {
    expect(migration).toMatch(
      /DriverLocationShare_active_key[\s\S]+WHERE "status" = 'Active'/
    );
  });

  it("scopes push-token uniqueness to the tenant", () => {
    expect(migration).toMatch(
      /MobileDevice_orgId_expoPushToken_key[\s\S]+ON "MobileDevice"\("orgId", "expoPushToken"\)[\s\S]+WHERE "expoPushToken" IS NOT NULL/
    );
  });

  it("adds operational availability independently from employment status", () => {
    expect(migration).toContain(
      `ADD COLUMN "availabilityStatus" TEXT NOT NULL DEFAULT 'Available'`
    );
    expect(migration).toContain(`ADD COLUMN "availabilityNote" TEXT`);
    expect(migration).toContain(`ADD COLUMN "availabilityUpdatedAt" TIMESTAMP(3)`);
  });
});
