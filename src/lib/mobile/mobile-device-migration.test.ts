import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "prisma/migrations/20260812180000_mobile_device_global_token_ownership/migration.sql",
  "utf8"
);

describe("global Expo token ownership migration", () => {
  it("reconciles duplicates before installing one global partial unique index", () => {
    const reconcile = migration.indexOf("WITH ranked AS");
    const guard = migration.indexOf("duplicate Expo token survived");
    const globalIndex = migration.indexOf(
      'CREATE UNIQUE INDEX "MobileDevice_expoPushToken_key"'
    );
    expect(reconcile).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(reconcile);
    expect(globalIndex).toBeGreaterThan(guard);
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "MobileDevice_expoPushToken_key"\s+ON public\."MobileDevice"\("expoPushToken"\)\s+WHERE "expoPushToken" IS NOT NULL/
    );
  });

  it("refuses a migration owner that cannot cross FORCE RLS", () => {
    expect(migration).toContain("rolsuper OR rolbypassrls");
    expect(migration).toContain(
      "mobile token ownership migration requires a BYPASSRLS migration role"
    );
  });

  it("exposes only an exact-token SECURITY DEFINER transfer", () => {
    expect(migration).toMatch(
      /CREATE FUNCTION public\.transfer_mobile_expo_push_token\([\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = pg_catalog/
    );
    expect(migration).toContain(
      "current_setting('app.current_org', true)"
    );
    expect(migration).toContain("WHERE \"expoPushToken\" = input_expo_push_token");
    expect(migration).toContain("pg_advisory_xact_lock");
    expect(migration).toContain("'mobile-expo-token-transfer'");
    expect(migration).not.toContain(
      "'mobile-expo-token:' || input_expo_push_token"
    );
    expect(migration).toContain(
      "REVOKE ALL PRIVILEGES\n  ON FUNCTION public.transfer_mobile_expo_push_token"
    );
    expect(migration).toContain(
      "GRANT EXECUTE ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE) TO rls_app"
    );
    expect(migration).not.toMatch(/RETURNS TABLE|SELECT [^;]*"orgId"/);
  });
});
