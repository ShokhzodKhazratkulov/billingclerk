import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260719120000_gmail_inbox_access/migration.sql"
  ),
  "utf8"
);

describe("Gmail inbox access migration", () => {
  it("adds safe defaults and bounded signature/settings checks", () => {
    expect(migration).toContain(
      `ADD COLUMN "accessMode" TEXT NOT NULL DEFAULT 'Everyone'`
    );
    expect(migration).toContain(
      `ADD COLUMN "settingsVersion" INTEGER NOT NULL DEFAULT 1`
    );
    expect(migration).toContain("GmailConnection_accessMode_check");
    expect(migration).toContain("GmailConnection_signatureHtml_size_check");
    expect(migration).toContain(
      "GmailConnection_signature_enabled_shape_check"
    );
  });

  it("enforces exactly one grant subject and same-tenant membership pointers", () => {
    expect(migration).toMatch(
      /"GmailInboxGrant_subject_check" CHECK \(\s*\("role" IS NOT NULL AND "userId" IS NULL\)\s*OR \("role" IS NULL AND "userId" IS NOT NULL\)/
    );
    for (const table of [
      "GmailInboxGrant",
      "GmailMessageReadReceipt",
    ]) {
      expect(migration).toMatch(
        new RegExp(
          `ALTER TABLE "${table}"[\\s\\S]*?FOREIGN KEY \\("userId", "orgId"\\)[\\s\\S]*?REFERENCES "UserOrganization"\\("userId", "orgId"\\)`
        )
      );
    }
  });

  it("pins read and send idempotency identities", () => {
    expect(migration).toContain(
      `CREATE UNIQUE INDEX "GmailReadReceipt_message_user_key"`
    );
    expect(migration).toContain(
      `CREATE UNIQUE INDEX "GmailSendAttempt_connection_user_request_key"`
    );
    expect(migration).toContain("GmailSendAttempt_payload_hash_check");
    expect(migration).toContain("GmailSendAttempt_sent_shape_check");
    const sendAttemptDdl =
      migration.match(
        /ALTER TABLE "GmailSendAttempt"[\s\S]*?(?=\n\n-- Every new tenant table)/
      )?.[0] ?? "";
    expect(sendAttemptDdl).not.toContain("UserOrganization");
    expect(sendAttemptDdl).not.toContain("GmailSendAttempt_user_org_fkey");
  });

  it("force-enables tenant isolation on every new table", () => {
    for (const table of [
      "GmailInboxGrant",
      "GmailMessageReadReceipt",
      "GmailSendAttempt",
    ]) {
      expect(migration).toContain(
        `ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`
      );
      expect(migration).toContain(
        `CREATE POLICY tenant_isolation ON public."${table}"`
      );
    }
  });
});
