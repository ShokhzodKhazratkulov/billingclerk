import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260719160000_gmail_customer_updates/migration.sql"
  ),
  "utf8"
);

describe("Gmail customer-update migration", () => {
  it("creates a versioned policy and durable, bounded delivery outbox", () => {
    expect(migration).toContain(
      'CREATE TABLE "GmailCustomerUpdatePolicy"'
    );
    expect(migration).toContain(
      'CREATE TABLE "GmailCustomerUpdateDelivery"'
    );
    expect(migration).toContain(
      'CONSTRAINT "GmailUpdatePolicy_enabled_shape_check"'
    );
    expect(migration).toContain(
      'CONSTRAINT "GmailUpdateDelivery_processing_shape_check"'
    );
    expect(migration).toContain(
      'CONSTRAINT "GmailUpdateDelivery_sent_shape_check"'
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "GmailUpdateDelivery_policy_schedule_key"'
    );
    expect(migration).toContain(
      'CREATE INDEX "GmailUpdateDelivery_org_retry_idx"'
    );
  });

  it("uses composite tenant keys for every cross-tenant relationship", () => {
    expect(migration).toMatch(
      /FOREIGN KEY \("orgId", "loadId"\)\s+REFERENCES "Load"\("orgId", "id"\)/
    );
    expect(migration).toMatch(
      /FOREIGN KEY \("orgId", "gmailConnectionId"\)\s+REFERENCES "GmailConnection"\("orgId", "id"\)/
    );
    expect(migration).toMatch(
      /FOREIGN KEY \("orgId", "policyId"\)\s+REFERENCES "GmailCustomerUpdatePolicy"\("orgId", "id"\)/
    );
    expect(migration).toMatch(
      /FOREIGN KEY \("orgId", "retryOfDeliveryId"\)\s+REFERENCES "GmailCustomerUpdateDelivery"\("orgId", "id"\)/
    );
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "GmailUpdateDelivery_org_id_key"\s+ON "GmailCustomerUpdateDelivery"\("orgId", "id"\)/
    );
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "GmailUpdateDelivery_retry_of_key"\s+ON "GmailCustomerUpdateDelivery"\("orgId", "retryOfDeliveryId"\)/
    );

    expect(migration).not.toMatch(
      /FOREIGN KEY \("loadId"\)\s+REFERENCES "Load"\("id"\)/
    );
    expect(migration).not.toMatch(
      /FOREIGN KEY \("(?:gmailConnectionId|policyId)"\)\s+REFERENCES/
    );
  });

  it.each([
    "GmailCustomerUpdatePolicy",
    "GmailCustomerUpdateDelivery",
  ])("force-enables tenant RLS on %s", (table) => {
    expect(migration).toContain(
      `ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`
    );
    expect(migration).toContain(
      `ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`
    );
    expect(migration).toMatch(
      new RegExp(
        `CREATE POLICY tenant_isolation ON public\\."${table}"` +
          `[\\s\\S]*?USING \\(\\("orgId" = current_setting\\('app\\.current_org'::text, true\\)\\)\\)` +
          `[\\s\\S]*?WITH CHECK \\(\\("orgId" = current_setting\\('app\\.current_org'::text, true\\)\\)\\)`
      )
    );
  });
});
