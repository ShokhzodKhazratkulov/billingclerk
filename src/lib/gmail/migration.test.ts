import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260718220000_gmail_workspace/migration.sql"
  ),
  "utf8"
);

describe("Gmail workspace migration", () => {
  it("fails closed until the initial Gmail watch is active", () => {
    expect(migration).toMatch(
      /"status" TEXT NOT NULL DEFAULT 'Connecting'/
    );
  });

  it("pins one live Google account to one tenant without revoked tombstone lockout", () => {
    for (const index of [
      "GmailConnection_googleAccountId_key",
      "GmailConnection_orgId_emailAddress_key",
    ]) {
      expect(migration).toMatch(
        new RegExp(
          `CREATE UNIQUE INDEX "${index}"[^;]*WHERE "status" <> 'Revoked';`
        )
      );
    }
    expect(migration).toContain(
      'CREATE INDEX "GmailConnection_orgId_googleAccountId_idx"'
    );
  });

  it("enforces same-tenant classification foreign keys", () => {
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "gmailConnectionId")'
    );
    expect(migration).toContain(
      'REFERENCES "GmailConnection"("orgId", "id")'
    );
  });

  it("force-enables tenant isolation on both new tables", () => {
    for (const table of ["GmailConnection", "GmailClassification"]) {
      expect(migration).toContain(
        `ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`
      );
      expect(migration).toContain(
        `CREATE POLICY tenant_isolation ON public."${table}"`
      );
    }
  });
});
