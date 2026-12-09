import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "prisma/migrations/20260715044111_p3_dispatch_loop/migration.sql"),
  "utf8"
);

describe("P3 sole migration", () => {
  it("contains only the authorized additive load/check-in changes", () => {
    expect(migration).toContain('ALTER TABLE "Load"');
    expect(migration).toContain('"boardPosition" INTEGER');
    expect(migration).toContain('"delayReason" TEXT');
    expect(migration).toContain('"delayedAt" TIMESTAMP(3)');
    expect(migration).toContain('"source" TEXT NOT NULL DEFAULT \'gps\'');
    expect(migration).toContain('ALTER COLUMN "lat" DROP NOT NULL');
    expect(migration).toContain('ALTER COLUMN "lng" DROP NOT NULL');
    expect(migration).not.toMatch(/DROP\s+(TABLE|COLUMN|INDEX)/i);
    expect(migration).not.toMatch(/CREATE\s+(TABLE|INDEX)/i);
  });
});

