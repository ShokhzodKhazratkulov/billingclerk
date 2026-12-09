import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260727120000_offline_idempotency/migration.sql"
  ),
  "utf8"
);

describe("Phase 5 offline idempotency migration", () => {
  it("adds stable mutation identities for photos, damages, and both signatures", () => {
    expect(sql).toContain('ADD COLUMN "pickupClientMutationId" TEXT');
    expect(sql).toContain('ADD COLUMN "deliveryClientMutationId" TEXT');
    expect(sql).toContain('ALTER TABLE "InspectionPhoto"');
    expect(sql).toContain('ALTER TABLE "InspectionDamage"');
  });

  it("uses partial unique indexes so legacy null identities remain legal", () => {
    expect(sql.match(/WHERE "clientMutationId" IS NOT NULL/g)).toHaveLength(2);
    expect(sql).toContain('WHERE "pickupClientMutationId" IS NOT NULL');
    expect(sql).toContain('WHERE "deliveryClientMutationId" IS NOT NULL');
  });
});
