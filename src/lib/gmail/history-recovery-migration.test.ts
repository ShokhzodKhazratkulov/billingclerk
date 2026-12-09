import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260719140000_gmail_history_recovery/migration.sql"
  ),
  "utf8"
);

describe("Gmail stale-history recovery migration", () => {
  it("persists page snapshots, pagination, counters, and CAS revision", () => {
    for (const column of [
      `"pageToken" TEXT`,
      `"nextPageToken" TEXT`,
      `"pageMessageRefs" TEXT`,
      `"pagesProcessed" INTEGER NOT NULL DEFAULT 0`,
      `"messagesDiscovered" INTEGER NOT NULL DEFAULT 0`,
      `"pageTokenRestarts" INTEGER NOT NULL DEFAULT 0`,
      `"revision" INTEGER NOT NULL DEFAULT 1`,
    ]) {
      expect(migration).toContain(column);
    }
    expect(migration).toContain(
      `"GmailHistoryRecovery_one_processing_per_connection_key"`
    );
    expect(migration).toContain(`WHERE "status" = 'Processing'`);
    expect(migration).toContain(`"pageTokenRestarts" BETWEEN 0 AND 1`);
  });

  it("keeps an explicit Review audit for Gmail's unreconstructable gap", () => {
    expect(migration).toContain(
      `"status" TEXT NOT NULL DEFAULT 'Processing'`
    );
    expect(migration).toContain(
      `CHECK ("status" IN ('Processing', 'Review'))`
    );
    expect(migration).toContain(
      `"lastErrorCode" = 'gmail_history_gap_unverifiable'`
    );
    expect(migration).toContain(`"lastErrorCode" IS NOT NULL`);
    expect(migration).toContain(`"completedAt" IS NOT NULL`);
  });

  it("binds recovery to the same tenant connection and force-enables RLS", () => {
    expect(migration).toMatch(
      /FOREIGN KEY \("orgId", "gmailConnectionId"\)[\s\S]*?REFERENCES "GmailConnection"\("orgId", "id"\)/
    );
    expect(migration).toContain(
      `ALTER TABLE public."GmailHistoryRecovery" FORCE ROW LEVEL SECURITY`
    );
    expect(migration).toContain(
      `CREATE POLICY tenant_isolation ON public."GmailHistoryRecovery"`
    );
  });
});
