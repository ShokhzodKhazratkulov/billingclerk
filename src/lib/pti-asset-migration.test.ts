import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "prisma/migrations/20260812150000_pti_asset_safety/migration.sql",
  "utf8"
);

describe("PTI asset-safety migration", () => {
  it("keeps additive asset columns nullable for historical rows", () => {
    for (const column of ["truckId", "trailerId", "tripId"]) {
      expect(migration).toContain(`ADD COLUMN "${column}" TEXT`);
      expect(migration).not.toContain(`ADD COLUMN "${column}" TEXT NOT NULL`);
    }
  });

  it("uses composite tenant foreign keys for every linked asset", () => {
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")'
    );
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")'
    );
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")'
    );
  });

  it("replaces every legacy PTI cross-table FK with a composite tenant key", () => {
    for (const [child, parent, column, constraint] of [
      ["PtiInspection", "Driver", "driverId", "PtiInspection_driverId_fkey"],
      ["PtiInspection", "PtiChecklistTemplate", "templateId", "PtiInspection_templateId_fkey"],
      ["PtiItemResult", "PtiInspection", "inspectionId", "PtiItemResult_inspectionId_fkey"],
      ["PtiPhoto", "PtiInspection", "inspectionId", "PtiPhoto_inspectionId_fkey"],
      ["PtiDefect", "PtiInspection", "inspectionId", "PtiDefect_inspectionId_fkey"],
    ] as const) {
      expect(migration).toContain(
        `ALTER TABLE public."${child}"`
      );
      expect(migration).toContain(
        `FOREIGN KEY ("orgId", "${column}")\n    REFERENCES public."${parent}"("orgId", "id")`
      );
      expect(migration).toContain(`DROP CONSTRAINT "${constraint}"`);
      expect(migration).not.toMatch(
        new RegExp(`FOREIGN KEY\\s*\\("${column}"\\)\\s*REFERENCES`)
      );
    }
  });

  it("creates the composite parent keys and template lookup index", () => {
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "PtiChecklistTemplate_orgId_id_key"'
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "PtiInspection_orgId_id_key"'
    );
    expect(migration).toContain(
      'CREATE INDEX "PtiInspection_orgId_templateId_idx"'
    );
  });

  it("pins defect vocabularies and the noncritical safety default", () => {
    expect(migration).toContain("ALTER COLUMN \"severity\" SET DEFAULT 'NeedsRepair'");
    expect(migration).toContain(
      "CHECK (\"severity\" IN ('Minor', 'NeedsRepair', 'OutOfService'))"
    );
    expect(migration).toContain(
      "CHECK (\"status\" IN ('Open', 'Repaired', 'DeferredSafe'))"
    );
  });
});
