import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260820143000_mcp_inbox_proposals/migration.sql"
  ),
  "utf8"
);

describe("MCP Inbox proposal migration", () => {
  it("applies atomically and makes the tenant table fail closed under RLS", () => {
    expect(migration).toContain("\nBEGIN;\n");
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(migration).toContain(
      'ALTER TABLE public."McpInboxProposal" ENABLE ROW LEVEL SECURITY'
    );
    expect(migration).toContain(
      'ALTER TABLE public."McpInboxProposal" FORCE ROW LEVEL SECURITY'
    );
    expect(migration).toMatch(
      /CREATE POLICY tenant_isolation[\s\S]*current_setting\('app\.current_org'/
    );
  });

  it("pins connector attribution and terminal-state consistency in checks", () => {
    expect(migration).toContain('"actorChannel" = \'mcp\'');
    expect(migration).toContain('"status" IN (\'Proposed\', \'Completed\', \'Superseded\')');
    expect(migration).toContain('"status" = \'Completed\'');
    expect(migration).toContain('"commandId" IS NOT NULL');
    expect(migration).toContain('"decidedByGrantId" IS NOT NULL');
    expect(migration).toContain('"status" = \'Superseded\'');
    expect(migration).toContain('"supersededAt" IS NOT NULL');
  });

  it("allows only one current proposal per item and preserves tenant-safe receipts", () => {
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "McpInboxProposal_open_item_unique"[\s\S]*WHERE "status" = 'Proposed'/
    );
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "McpInboxProposal_open_dedupe_unique"[\s\S]*WHERE "status" = 'Proposed'/
    );
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "itemId") REFERENCES "InboxItem"("orgId", "id")'
    );
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "commandId") REFERENCES "InboxCommand"("orgId", "id")'
    );
  });
});
