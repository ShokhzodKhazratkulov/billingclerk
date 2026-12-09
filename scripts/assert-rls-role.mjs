#!/usr/bin/env node
/**
 * Deploy-time RLS role gate — runs inside `npm run build` (see package.json).
 *
 * Vercel builds run with the target environment's env vars, so a PRODUCTION
 * build can verify DATABASE_URL connects as the NOBYPASSRLS rls_app role and
 * FAIL THE BUILD if not — the deploy is marked failed and the previous
 * deployment stays live. This is the only true deploy gate: the runtime guard
 * in src/lib/db.ts (assertRlsRole) can only fail requests after the deploy has
 * already gone live (fail-closed 500s), not stop it shipping.
 *
 * No-op everywhere except VERCEL_ENV=production (preview/dev/CI/local builds
 * deliberately use the owner role — docs/RLS_ACTIVATION.md). Opt in anywhere
 * with RLS_ASSERT=1.
 */
import pg from "pg";

const triggered =
  process.env.VERCEL_ENV === "production" || process.env.RLS_ASSERT === "1";
if (!triggered) {
  console.log("[rls-gate] skipped (not a production build)");
  process.exit(0);
}

const url = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
if (!url) {
  console.error("[rls-gate] FATAL: DATABASE_URL is unset in a production build.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
  const { rows } = await client.query(
    `SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
     FROM pg_roles WHERE rolname = current_user`
  );
  const row = rows[0];
  if (!row) throw new Error("could not resolve current_user in pg_roles");
  if (row.bypass || row.isSuper) {
    console.error(
      `[rls-gate] FATAL: production DATABASE_URL connects as "${row.user}" ` +
        `(bypassrls=${row.bypass}, superuser=${row.isSuper}) — every RLS policy would be ` +
        `INERT. Failing the build so the previous deployment stays live. ` +
        `Point DATABASE_URL at the rls_app role (db/rls_app_grants.sql).`
    );
    process.exit(1);
  }
  console.log(`[rls-gate] OK: production build connects as "${row.user}" (NOBYPASSRLS, non-superuser).`);
} catch (e) {
  console.error("[rls-gate] FATAL:", e instanceof Error ? e.message : e);
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}
