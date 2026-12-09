import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TRIP_EXPERIENCE_RESULTS_BY_EVENT } from "./experience-contract";

const migration = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260823210000_trip_experience_events/migration.sql"
  ),
  "utf8"
);

describe("Trip experience telemetry migration", () => {
  it("is one additive, atomic expansion with no destructive contraction", () => {
    expect(migration).toContain("BEGIN;");
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(migration).toContain('CREATE TABLE public."TripExperienceEvent"');
    expect(migration).not.toMatch(/^\s*DROP\b/m);
    expect(migration).not.toMatch(/^\s*(DELETE|UPDATE)\b/m);
    expect(migration).not.toMatch(
      /ALTER TABLE public\."(?!TripExperienceEvent")/
    );
  });

  it("stores only opaque identities, closed codes, and bounded measurements", () => {
    const tableBody = migration
      .split('CREATE TABLE public."TripExperienceEvent" (')[1]
      ?.split("\n);")[0];
    expect(tableBody).toBeDefined();
    for (const forbidden of [
      "metadata",
      "message",
      "label",
      "address",
      "latitude",
      "longitude",
      "customer",
      "driver",
      "vin",
    ]) {
      expect(tableBody?.toLowerCase()).not.toContain(`"${forbidden}`);
    }
    expect(migration).toContain('"eventId" TEXT NOT NULL');
    expect(migration).toContain('"sessionId" TEXT');
    expect(migration).toContain('"tripId" TEXT');
    expect(migration).toContain(
      'CHECK ("durationMs" IS NULL OR "durationMs" BETWEEN 0 AND 3600000)'
    );
    expect(migration).toContain(
      'CHECK ("candidateCount" IS NULL OR "candidateCount" BETWEEN 0 AND 12)'
    );
    expect(migration).toContain(
      'CHECK ("loadCount" IS NULL OR "loadCount" BETWEEN 0 AND 250)'
    );
    expect(migration).toContain(
      'CHECK ("stopCount" IS NULL OR "stopCount" BETWEEN 0 AND 250)'
    );
  });

  it("keeps the database event/result vocabulary aligned with the client contract", () => {
    for (const [eventName, resultCodes] of Object.entries(
      TRIP_EXPERIENCE_RESULTS_BY_EVENT
    )) {
      const resultExpression =
        resultCodes.length === 1
          ? `"resultCode" = '${resultCodes[0]}'`
          : `"resultCode" IN (${resultCodes.map((code) => `'${code}'`).join(", ")})`;
      expect(migration).toContain(
        `"eventName" = '${eventName}' AND ${resultExpression}`
      );
    }
  });

  it("enforces tenant-safe identity, retry uniqueness, and useful indexes", () => {
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")'
    );
    expect(migration).toContain('ON DELETE SET NULL ("tripId") ON UPDATE CASCADE');
    expect(migration).toContain('"TripExperienceEvent_orgId_eventId_key"');
    expect(migration).toContain(
      'ON public."TripExperienceEvent"("orgId", "eventId")'
    );
    for (const index of [
      "TripExperienceEvent_orgId_eventName_resultCode_createdAt_idx",
      "TripExperienceEvent_orgId_userId_createdAt_idx",
      "TripExperienceEvent_orgId_sessionId_createdAt_idx",
      "TripExperienceEvent_orgId_tripId_createdAt_idx",
    ]) {
      expect(migration).toContain(index);
    }
  });

  it("forces RLS and grants only tenant SELECT plus append-only INSERT", () => {
    expect(migration).toContain(
      'ALTER TABLE public."TripExperienceEvent" ENABLE ROW LEVEL SECURITY'
    );
    expect(migration).toContain(
      'ALTER TABLE public."TripExperienceEvent" FORCE ROW LEVEL SECURITY'
    );
    expect(migration).toMatch(
      /CREATE POLICY tenant_isolation[^;]+FOR SELECT[^;]+USING \("orgId" = current_setting\('app\.current_org', true\)\)/
    );
    expect(migration).toMatch(
      /CREATE POLICY tenant_insert[^;]+FOR INSERT[^;]+WITH CHECK \("orgId" = current_setting\('app\.current_org', true\)\)/
    );
    expect(migration).not.toMatch(/CREATE POLICY[^;]+FOR (?:ALL|UPDATE|DELETE)/);
    expect(migration).not.toMatch(/^\s*(?:GRANT|REVOKE)\b/m);
  });
});
