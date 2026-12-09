import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "prisma/migrations/20260812170000_mobile_push_receipts/migration.sql",
  "utf8"
);

describe("mobile push receipt migration", () => {
  it("installs tenant RLS as an enforced read/write boundary", () => {
    expect(migration).toContain(
      'ALTER TABLE public."MobilePushReceipt" ENABLE ROW LEVEL SECURITY'
    );
    expect(migration).toContain(
      'ALTER TABLE public."MobilePushReceipt" FORCE ROW LEVEL SECURITY'
    );
    expect(migration).toMatch(
      /CREATE POLICY tenant_isolation ON public\."MobilePushReceipt"[\s\S]*?USING \("orgId" = current_setting\('app\.current_org', true\)\)[\s\S]*?WITH CHECK \("orgId" = current_setting\('app\.current_org', true\)\)/
    );
  });

  it("grants the RLS runtime role every operation the worker performs", () => {
    expect(migration).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE\s+ON TABLE public\."MobilePushReceipt" TO rls_app/
    );
    expect(migration).toContain(
      "SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app'"
    );
  });

  it("pins receipt identity, polling order, and terminal state constraints", () => {
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "MobilePushReceipt_orgId_receiptId_key"'
    );
    expect(migration).toContain(
      'CREATE INDEX "MobilePushReceipt_orgId_status_availableAt_idx"'
    );
    expect(migration).toContain(
      "CHECK (\"status\" IN ('Pending', 'Ok', 'Error', 'Missing'))"
    );
    expect(migration).toContain('CHECK ("attempts" >= 0)');
  });
});
