import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const migration = readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260821220000_trip_settlement_integration/migration.sql"
  ),
  "utf8"
);

describe("Trip settlement integration migration", () => {
  it("is atomic", () => {
    expect(migration.trimStart().match(/^--[\s\S]*?\bBEGIN;/)?.[0]).toBeTruthy();
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("adds tenant-safe Trip references and both query indexes", () => {
    expect(migration).toMatch(
      /SettlementLine_trip_fkey[\s\S]*FOREIGN KEY \("orgId", "tripId"\)[\s\S]*"Trip"\("orgId", "id"\)/
    );
    expect(migration).toMatch(
      /DriverExpense_trip_fkey[\s\S]*FOREIGN KEY \("orgId", "tripId"\)[\s\S]*"Trip"\("orgId", "id"\)/
    );
    expect(migration).toContain("SettlementLine_orgId_tripId_kind_idx");
    expect(migration).toContain("DriverExpense_orgId_tripId_idx");
  });

  it("makes earning source grains exclusive and Trip provenance mandatory", () => {
    expect(migration).toContain("SettlementLine_earning_source_shape_check");
    expect(migration).toMatch(/"kind" = 'load'[\s\S]*"loadId" IS NOT NULL[\s\S]*"tripId" IS NULL/);
    expect(migration).toMatch(
      /"loadId" IS NULL AND "sourceType" IS NOT NULL[\s\S]*"sourceType" = 'manual'[\s\S]*"tripId" IS NULL/
    );
    expect(migration).toMatch(/"kind" = 'trip'[\s\S]*"loadId" IS NULL[\s\S]*"tripId" IS NOT NULL/);
    expect(migration).toMatch(/"sourceType" IS NOT NULL[\s\S]*"sourceType" = 'trip-pay'[\s\S]*"sourceSnapshot" IS NOT NULL/);
    expect(migration).toMatch(/"proposedAmountCents" IS NOT NULL[\s\S]*"proposedAmountCents" = "amountCents"/);
  });

  it("preserves the expense tenant key when a Trip association is deleted", () => {
    expect(migration).toContain('ON DELETE SET NULL ("tripId")');
  });
});
