import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260719130000_gmail_recon_bridge/migration.sql"
  ),
  "utf8"
);

describe("Gmail recon bridge migration", () => {
  it("pins one delivery ledger row to an exact connection and message", () => {
    expect(migration).toContain(
      `CREATE UNIQUE INDEX "GmailReconIngestion_connection_message_key"`
    );
    expect(migration).toMatch(
      /FOREIGN KEY \("orgId", "gmailConnectionId"\)[\s\S]*?REFERENCES "GmailConnection"\("orgId", "id"\)/
    );
    expect(migration).toContain("GmailReconIngestion_history_id_check");
    expect(migration).toContain("GmailReconIngestion_terminal_shape_check");
  });

  it("stores no email body and force-enables tenant RLS", () => {
    expect(migration).not.toMatch(/"body"|"raw"|"subject"|"from"/i);
    expect(migration).toContain(
      `ALTER TABLE public."GmailReconIngestion" FORCE ROW LEVEL SECURITY`
    );
    expect(migration).toContain(
      `CREATE POLICY tenant_isolation ON public."GmailReconIngestion"`
    );
  });
});
