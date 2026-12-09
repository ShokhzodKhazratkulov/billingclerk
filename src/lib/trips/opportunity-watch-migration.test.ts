import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TRIP_OPPORTUNITY_WATCH_RESULT_CODES } from "./opportunity-watch-contract";

const path = resolve(
  process.cwd(),
  "prisma/migrations/20260823220000_trip_opportunity_watches/migration.sql"
);
const sql = readFileSync(path, "utf8");

function tableBody(name: string): string {
  const start = sql.indexOf(`CREATE TABLE public."${name}"`);
  const end = sql.indexOf("\n);", start);
  if (start < 0 || end < 0) throw new Error(`Missing ${name} table`);
  return sql.slice(start, end);
}

describe("Trip opportunity watch migration", () => {
  it("is an additive, atomic forward migration after Trip telemetry", () => {
    expect(path).toContain("20260823220000");
    expect(sql.trimStart().startsWith("-- Proactive Trip opportunity")).toBe(true);
    expect(sql).toContain("BEGIN;");
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(sql).not.toMatch(/DROP TABLE|ALTER TABLE .* DROP COLUMN/i);
  });

  it("stores only opaque references, typed metrics, and bounded configuration", () => {
    const watch = tableBody("TripOpportunityWatch");
    const alert = tableBody("TripOpportunityAlert");
    expect(watch).toContain('"cadenceMinutes" BETWEEN 15 AND 1440');
    expect(watch).toContain('"maxAlertsPerRun" BETWEEN 1 AND 5');
    expect(watch).toContain('"alertTtlMinutes" BETWEEN 60 AND 10080');
    expect(alert).toContain('"confirmedGrossCents" INTEGER NOT NULL');
    expect(alert).toContain('"grossPerIncrementalMileCents" INTEGER NOT NULL');
    expect(alert).toContain('"sourceType" = \'available_haulspan_loads\'');
    expect(alert).toContain('"provider" = \'mapbox\'');
    expect(alert).toContain(
      'CHECK ("version" >= 1 AND "watchVersion" >= 1 AND "tripVersion" >= 0)'
    );
    for (const forbidden of [
      "customerName",
      "driverName",
      "email",
      "address",
      "latitude",
      "longitude",
      "vin",
      "message",
      "metadata",
    ]) {
      expect(alert.toLowerCase()).not.toContain(`"${forbidden.toLowerCase()}"`);
    }
  });

  it("keeps migration and wire result-code vocabularies exactly equal", () => {
    const constraint = sql.match(
      /TripOpportunityWatch_resultCode_check[\s\S]*?"lastRunResultCode" IN \(([\s\S]*?)\)\s*\),/
    )?.[1];
    expect(constraint).toBeDefined();
    const codes = [...(constraint?.matchAll(/'([^']+)'/g) ?? [])]
      .map((match) => match[1])
      .sort();
    expect(codes).toEqual([...TRIP_OPPORTUNITY_WATCH_RESULT_CODES].sort());
  });

  it("uses composite tenant FKs, full identities, and the active partial unique", () => {
    expect(sql).toContain(
      'FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")'
    );
    expect(sql).toContain(
      'FOREIGN KEY ("orgId", "watchId") REFERENCES public."TripOpportunityWatch"("orgId", "id")'
    );
    expect(sql).toContain(
      'FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")'
    );
    expect(sql).toContain('"TripOpportunityWatch_orgId_id_key"');
    expect(sql).toContain('"TripOpportunityAlert_orgId_id_key"');
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "TripOpportunityAlert_active_watch_load_key"[\s\S]*?WHERE "status" IN \('New', 'Viewed'\)/
    );
    expect(sql).toContain('"TripOpportunityAlert_orgId_alertFingerprint_key"');
  });

  it("forces tenant RLS for reads and both write directions without deletes", () => {
    const tables = ["TripOpportunityWatch", "TripOpportunityAlert"] as const;
    for (const [index, table] of tables.entries()) {
      expect(sql).toContain(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`);
      const start = sql.indexOf(`ALTER TABLE public."${table}" ENABLE`);
      const next = tables[index + 1];
      const end = next
        ? sql.indexOf(`ALTER TABLE public."${next}" ENABLE`, start)
        : sql.indexOf("COMMIT;", start);
      const section = sql.slice(start, end);
      expect(section).toContain("FOR SELECT USING");
      expect(section).toContain("FOR INSERT WITH CHECK");
      expect(section).toContain("FOR UPDATE");
      expect(section).toContain("USING (\"orgId\" = current_setting('app.current_org', true))");
      expect(section).toContain("WITH CHECK (\"orgId\" = current_setting('app.current_org', true))");
    }
    expect(sql).not.toMatch(/FOR DELETE|GRANT .*TripOpportunity/i);
  });
});
