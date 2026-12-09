import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260802235000_mcp_phase0_foundation/migration.sql"
  ),
  "utf8"
);

describe("MCP foundation migration", () => {
  it("applies the auth foundation atomically", () => {
    expect(migration).toContain("\nBEGIN;\n");
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("uses a partial live-grant unique index and leaves McpGrant bootstrap-global", () => {
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "McpGrant_live_unique"[\s\S]*WHERE "revokedAt" IS NULL;/
    );
    expect(migration).not.toMatch(/ALTER TABLE public\."McpGrant" ENABLE ROW LEVEL SECURITY/);
  });

  it("serializes token insertion against grant revocation", () => {
    expect(migration).toContain("CREATE FUNCTION public.enforce_mcp_token_live_grant()");
    expect(migration).toContain("FOR SHARE;");
    expect(migration).toContain('g."id" = NEW."mcpGrantId"');
    expect(migration).toContain('"mcpGrantId" TEXT NOT NULL');
    expect(migration).toContain('BEFORE INSERT ON public."OauthAccessToken"');
    expect(migration).not.toContain("SECURITY DEFINER");
  });

  it("creates referenced uniqueness before OAuth client foreign keys", () => {
    expect(migration.indexOf('"OauthApplication_clientId_key"')).toBeLessThan(
      migration.indexOf('"OauthAccessToken_clientId_fkey"')
    );
    expect(migration.indexOf('"OauthApplication_clientId_key"')).toBeLessThan(
      migration.indexOf('"OauthConsent_clientId_fkey"')
    );
  });

  it("makes grant identity immutable at the database boundary", () => {
    expect(migration).toContain("CREATE FUNCTION public.enforce_mcp_grant_identity_immutable()");
    expect(migration).toContain('BEFORE UPDATE ON public."McpGrant"');
  });

  it("stores an atomic single-use marker for refresh-token rotation", () => {
    expect(migration).toContain('"refreshTokenConsumedAt" TIMESTAMP(3)');
  });

  it("persists a hashed authorization-code replay binding to the exact grant", () => {
    expect(migration).toContain('CREATE TABLE public."McpAuthorizationCode"');
    expect(migration).toContain('"codeHash" TEXT NOT NULL');
    expect(migration).toContain('"exchangeClaimedAt" TIMESTAMP(3)');
    expect(migration).toContain('"codeChallenge" TEXT NOT NULL');
    expect(migration).toContain('"expiresAt" TIMESTAMP(3) NOT NULL');
    expect(migration).toContain('"McpAuthorizationCode_codeHash_key"');
    expect(migration).toContain('REFERENCES public."McpGrant"("id")');
    expect(migration).toMatch(
      /"McpAuthorizationCode_unclaimed_expiry_idx"[\s\S]*WHERE "exchangeClaimedAt" IS NULL;/
    );
  });

  it("aligns the legacy nullable user name with the installed token path", () => {
    expect(migration).toContain(
      'ALTER TABLE public."User" ALTER COLUMN "name" SET NOT NULL'
    );
    expect(migration).not.toContain('UPDATE public."User" SET "name"');
  });
});

const capabilitiesMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260805010000_mcp_grant_capabilities/migration.sql"
  ),
  "utf8"
);

/**
 * F4: this file previously read only the foundation migration above, so a
 * future `CREATE OR REPLACE` on `enforce_mcp_grant_identity_immutable` that
 * dropped the capabilities guard — or a column definition that silently lost
 * its safe default — would land green. Guard the write-capability substrate
 * migration by the same measured-not-assumed standard.
 */
describe("MCP grant capabilities migration", () => {
  it("applies atomically", () => {
    expect(capabilitiesMigration).toContain("\nBEGIN;\n");
    expect(capabilitiesMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("adds the capabilities column defaulted to read-only for every existing row", () => {
    expect(capabilitiesMigration).toMatch(
      /ADD COLUMN "capabilities" TEXT\[\] NOT NULL DEFAULT ARRAY\['read'\]::TEXT\[\]/
    );
  });

  it("widens the identity-immutability trigger to also cover capabilities", () => {
    expect(capabilitiesMigration).toContain(
      "CREATE OR REPLACE FUNCTION public.enforce_mcp_grant_identity_immutable()"
    );
    expect(capabilitiesMigration).toContain(
      'NEW."capabilities" IS DISTINCT FROM OLD."capabilities"'
    );
    // The prior identity fields must still be guarded — this is a widening
    // of the existing trigger, not a replacement that drops coverage.
    expect(capabilitiesMigration).toContain(
      'NEW."userId" IS DISTINCT FROM OLD."userId"'
    );
    expect(capabilitiesMigration).toContain(
      'NEW."clientId" IS DISTINCT FROM OLD."clientId"'
    );
    expect(capabilitiesMigration).toContain(
      'NEW."orgId" IS DISTINCT FROM OLD."orgId"'
    );
  });
});
