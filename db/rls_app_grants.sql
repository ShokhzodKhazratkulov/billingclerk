-- P3 RLS activation DDL — run ONCE as the table OWNER (neondb_owner), out-of-band.
-- NOT a Prisma migration (needs a generated password, must not run as rls_app).
-- See docs/RLS_ACTIVATION.md for the full runbook + verification + rollback.
--
-- Generate a password (openssl rand -hex 24), replace :PASSWORD, store it in the
-- deployment secret manager as part of the runtime DATABASE_URL. NEVER commit a
-- real password to this file.

-- Non-bypass LOGIN role for the app runtime. Re-running CREATE on an existing
-- role errors (42710) — that's fine, it means activation already happened.
CREATE ROLE rls_app LOGIN PASSWORD ':PASSWORD' NOBYPASSRLS;

GRANT USAGE ON SCHEMA public TO rls_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rls_app;
-- Retained inspection evidence is append-only for the runtime.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."PtiSubmissionFence", public."ExternalInspectionAttestation", public."PtiPolicyException" FROM rls_app;
-- Reapply the named retention ACLs from the ledger, factoring and accident migrations.
REVOKE DELETE ON TABLE public."InvoicePayment", public."RemittanceBatch", public."LoadAccessorial", public."Factor", public."Accident" FROM rls_app;
REVOKE UPDATE, DELETE ON TABLE public."AccidentPoliceReport" FROM rls_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rls_app;

-- Gmail Pub/Sub must resolve an address before app.current_org is known. Its
-- bootstrap tables contain a private HMAC key and opaque route index, so the
-- runtime gets only the exact-match resolver—not direct table access. Keep
-- this exception after the blanket table grant above.
REVOKE ALL PRIVILEGES
  ON TABLE public."GmailPushRoutingKey", public."GmailPushRoute"
  FROM rls_app;
GRANT EXECUTE
  ON FUNCTION public.resolve_gmail_push_route(TEXT)
  TO rls_app;

-- A fresh runtime role may be created AFTER migrations, so it did not receive
-- the migration's conditional grant. This exact-token function is the only
-- mobile registration capability crossing tenant RLS; never grant all functions.
GRANT EXECUTE
  ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE)
  TO rls_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rls_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO rls_app;

-- Verify (should print rolbypassrls=f, rolcanlogin=t):
-- SELECT rolname, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname='rls_app';
