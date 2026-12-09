import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260719150000_gmail_push_routing/migration.sql"
  ),
  "utf8"
);

describe("Gmail push routing migration", () => {
  it("stores only a secret HMAC key and opaque route target", () => {
    expect(migration).toContain(
      'CREATE TABLE public."GmailPushRoutingKey"'
    );
    expect(migration).toContain(
      'VALUES (1, public.gen_random_bytes(32))'
    );
    expect(migration).toContain(
      'CREATE TABLE public."GmailPushRoute"'
    );
    expect(migration).toContain('"emailRoutingHash" VARCHAR(64) NOT NULL');
    expect(migration).toContain(
      'CONSTRAINT "GmailPushRoute_pkey" PRIMARY KEY ("emailRoutingHash")'
    );

    const routeTable = migration.match(
      /CREATE TABLE public\."GmailPushRoute" \(([\s\S]*?)\n\);/
    )?.[1];
    expect(routeTable).toBeDefined();
    expect(routeTable).not.toMatch(/emailAddress|message|subject|body|token/i);
  });

  it("backfills active connections and rejects duplicate normalized addresses", () => {
    expect(migration).toMatch(
      /FROM public\."GmailConnection" AS c[\s\S]*?WHERE c\."status" = 'Active'[\s\S]*?GROUP BY public\.gmail_push_routing_hash/
    );
    expect(migration).toContain(
      "Cannot create Gmail push routes: duplicate active normalized address"
    );
    expect(migration).toContain(
      "Cannot create Gmail push routes: invalid active routing address"
    );
    expect(migration).toMatch(
      /INSERT INTO public\."GmailPushRoute"[\s\S]*?public\.gmail_push_routing_hash\(c\."emailAddress"\)[\s\S]*?WHERE c\."status" = 'Active';/
    );
  });

  it("keeps route lifecycle atomic with connection status and identity", () => {
    expect(migration).toContain(
      'CREATE TRIGGER "GmailConnection_sync_push_route"'
    );
    expect(migration).toContain(
      'AFTER INSERT OR DELETE OR UPDATE OF "status", "emailAddress", "orgId"'
    );
    expect(migration).toContain(
      `IF TG_OP <> 'DELETE' AND NEW."status" = 'Active' THEN`
    );
    expect(migration).toContain(
      'DELETE FROM public."GmailPushRoute"'
    );
    expect(migration).not.toMatch(
      /ON CONFLICT\s*\("emailRoutingHash"\)\s*DO UPDATE/i
    );
  });

  it("exposes only exact opaque lookup while revoking route and key access", () => {
    expect(migration).toMatch(
      /CREATE FUNCTION public\.resolve_gmail_push_route\(input_email TEXT\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = pg_catalog/
    );
    expect(migration).toMatch(
      /RETURNS TABLE \("orgId" TEXT, "connectionId" TEXT\)/
    );
    expect(migration).toContain(
      'REVOKE ALL PRIVILEGES ON TABLE public."GmailPushRoutingKey" FROM rls_app'
    );
    expect(migration).toContain(
      'REVOKE ALL PRIVILEGES ON TABLE public."GmailPushRoute" FROM rls_app'
    );
    expect(migration).toContain(
      "GRANT EXECUTE ON FUNCTION public.resolve_gmail_push_route(TEXT) TO rls_app"
    );
    expect(migration).not.toMatch(
      /GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE)[\s\S]*?GmailPush(?:Route|RoutingKey)[\s\S]*?rls_app/i
    );
  });
});
