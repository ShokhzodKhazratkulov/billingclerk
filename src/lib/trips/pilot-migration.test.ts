import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "prisma/migrations/20260821110000_trip_pilot_events/migration.sql"),
  "utf8"
);
const userDayMigration = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260821113000_trip_pilot_user_day_unique/migration.sql"
  ),
  "utf8"
);
const executableSql = migration
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

describe("Trip pilot migration", () => {
  it("is atomic and constrains the closed surface vocabulary", () => {
    expect(executableSql.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(executableSql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(migration).toContain("CREATE TABLE public.\"TripPilotEvent\"");
    expect(migration).toContain("CHECK (\"surface\" IN ('TripBoard', 'DispatchWeek'))");
  });

  it("uses tenant-safe RLS and adds no runtime grants", () => {
    expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
    expect(migration).toContain("FORCE ROW LEVEL SECURITY");
    expect(migration.match(/CREATE POLICY tenant_isolation/g)).toHaveLength(1);
    expect(migration).toContain("current_setting('app.current_org', true)");
    expect(executableSql).not.toMatch(/\bGRANT\b/i);
  });

  it("deduplicates event ids within an organization", () => {
    expect(migration).toContain("\"TripPilotEvent_orgId_eventId_key\"");
    expect(migration).toContain("(\"orgId\", \"eventId\")");
  });

  it("deduplicates browser sessions into authenticated user-days", () => {
    const sql = userDayMigration
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sql.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(userDayMigration).toContain(
      "\"TripPilotEvent_orgId_userId_surface_day_key\""
    );
    expect(userDayMigration).toContain("(\"createdAt\"::date)");
  });
});
