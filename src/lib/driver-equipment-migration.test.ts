import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "prisma/migrations/20260812204500_driver_equipment_assignment/migration.sql",
  "utf8"
);

describe("driver equipment assignment migration", () => {
  it("keeps links nullable and never fabricates assets from legacy text", () => {
    expect(migration).toContain('ADD COLUMN "truckId" TEXT');
    expect(migration).toContain('ADD COLUMN "trailerId" TEXT');
    expect(migration).not.toContain('ADD COLUMN "truckId" TEXT NOT NULL');
    expect(migration).not.toMatch(/INSERT INTO public\."(?:Truck|Trailer)"/);
    expect(migration).not.toMatch(/UPDATE public\."Load"/);
  });

  it("uses composite tenant foreign keys for both links", () => {
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")'
    );
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")'
    );
  });

  it("indexes both driver-to-asset lookups", () => {
    expect(migration).toContain(
      'CREATE INDEX "Driver_orgId_truckId_idx" ON public."Driver"("orgId", "truckId")'
    );
    expect(migration).toContain(
      'CREATE INDEX "Driver_orgId_trailerId_idx" ON public."Driver"("orgId", "trailerId")'
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "Driver_orgId_truckId_active_key"'
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "Driver_orgId_trailerId_active_key"'
    );
    expect(migration).toContain(
      'WHERE "truckId" IS NOT NULL AND "status" <> \'Inactive\''
    );
  });
});
