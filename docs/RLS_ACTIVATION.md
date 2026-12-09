# P3 Row-Level Security — Activation Runbook

RLS policies (ENABLE + FORCE + deny-by-default `tenant_isolation`) ship in the
Prisma migration `20260629004823_p3_rls_policies`. Those policies are **inert**
until the application connects as a **non-bypass** Postgres role, because every
default Neon role (`neondb_owner`, `cloud_admin`, …) has `BYPASSRLS`.

This file is the reproducible record of the one-time, owner-run, out-of-band
activation step — the `rls_app` role + its GRANTs + the Vercel env swap. It is
NOT a Prisma migration on purpose: it needs a generated password, must run once
as the table owner, and must never run under `rls_app` itself. A fresh DB
rebuilt from migrations will have the policies but be effectively RLS-off (owner
connection bypasses) until these steps are re-run.

## 1. Create the non-bypass role + grants (run as the OWNER, e.g. neondb_owner)

Generate a strong password first (`openssl rand -hex 24`), substitute below, and
store it in the deployment's secret manager (Vercel env, as part of the runtime
`DATABASE_URL`). See `db/rls_app_grants.sql` for the exact DDL.

```sql
-- non-bypass LOGIN role for the app runtime
CREATE ROLE rls_app LOGIN PASSWORD '<GENERATED>' NOBYPASSRLS;

-- schema + CRUD on existing tables + sequence usage
GRANT USAGE ON SCHEMA public TO rls_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rls_app;
-- Retained inspection evidence is append-only for the runtime.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."PtiSubmissionFence", public."ExternalInspectionAttestation", public."PtiPolicyException" FROM rls_app;
-- Reapply the named retention ACLs from the ledger, factoring and accident migrations.
REVOKE DELETE ON TABLE public."InvoicePayment", public."RemittanceBatch", public."LoadAccessorial", public."Factor", public."Accident" FROM rls_app;
REVOKE UPDATE, DELETE ON TABLE public."AccidentPoliceReport" FROM rls_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rls_app;

-- Role creation after migrations misses their conditional function grant.
-- Grant only the exact-token mobile transfer, never all functions.
GRANT EXECUTE
  ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE)
  TO rls_app;

-- future tables/sequences (new migrations) usable without re-granting.
-- Applies to objects created by the role that runs migrations (the owner).
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rls_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO rls_app;
```

Note: `rls_app` is deliberately granted CRUD on ALL tables, not only the 7
governed ones — it needs the bootstrap/auth tables (User, Session, Account,
Organization, UserOrganization, Invitation, AppConfig) too. RLS, not GRANTs, is
what scopes the 7 tenant tables; the non-governed tables are protected at the
app layer (requireRole / allowlist). `rls_app` is non-bypass + non-owner, so it
cannot ALTER schema, DROP, or escape any policy.

## 2. Verify as rls_app BEFORE swapping prod (connect AS rls_app, not via SET ROLE)

`SET ROLE rls_app` from an owner session does NOT enforce RLS — bypass is
evaluated on the authenticated login role. Only a real login connection as
`rls_app` is a valid test. Expected: no GUC → 0 rows on all 7 governed tables;
bootstrap tables readable with no GUC; `set_config('app.current_org', orgId, true)`
→ only that org's rows; cross-org INSERT rejected by `WITH CHECK`.

## 3. Swap the runtime connection (Vercel env), MIGRATE first

```
MIGRATE_DATABASE_URL = <owner connection>      # set FIRST — migrations keep BYPASSRLS
DATABASE_URL         = <rls_app connection>    # runtime now non-bypass → RLS enforces
```

`prisma.config.ts` reads `MIGRATE_DATABASE_URL || DATABASE_URL` so
`prisma migrate deploy` always runs as the owner. ⚠️ If `MIGRATE_DATABASE_URL`
is unset in an environment whose `DATABASE_URL` points at `rls_app`, migrations
will try to run as `rls_app` and fail (no DDL rights) — fail-safe (breaks
loudly) but a deploy landmine. Keep both set in every env that runs migrations.

Redeploy. RLS is now live.

## 4. Rollback (instant)

Revert Vercel `DATABASE_URL` to the owner connection + redeploy. The owner
bypasses RLS, so the app behaves as pre-activation. No DB change needed.

## Activation log

- 2026-06-29: `rls_app` created on prod (Neon `ep-lingering-violet-ai6nu2hl`),
  grants applied, verified 15/15 as rls_app on real data, Vercel prod
  `DATABASE_URL` swapped, redeployed, crons smoke-tested green. Password stored
  in Vercel prod env only.
