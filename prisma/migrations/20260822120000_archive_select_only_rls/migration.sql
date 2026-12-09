-- Freeze the three legacy Inbox archives at the RLS layer.
--
-- The original archive migration revoked INSERT/UPDATE/DELETE from `rls_app`
-- when that role already existed. A clean environment can legitimately create
-- the role after migrations and then issue a broad table grant, which restores
-- the SQL privileges. Privileges alone are therefore not a durable freeze.
--
-- A SELECT-only policy is the database-enforced backstop: even if a later
-- bootstrap grants DML, a NOBYPASSRLS application role still has no applicable
-- INSERT, UPDATE, or DELETE policy and PostgreSQL denies the write. The REVOKE
-- remains below as defense in depth for environments where the role exists.
--
-- This is a forward migration because 20260819040000 has already been applied
-- in production and its checksum must remain immutable. Mixed-version safety:
-- runtime code has no archive writer; all current consumers are read-only.
-- Operator rollback, if a deliberate archive writer is ever designed: drop
-- these SELECT policies and recreate the former FOR ALL tenant policies with
-- the same tenant expression, then grant only that writer's narrow privileges.

BEGIN;

DROP POLICY "tenant_isolation" ON public."AgentActionArchive";
CREATE POLICY "tenant_isolation" ON public."AgentActionArchive"
  FOR SELECT
  USING ("orgId" = current_setting('app.current_org', true));

DROP POLICY "tenant_isolation" ON public."NeedsAttentionItemArchive";
CREATE POLICY "tenant_isolation" ON public."NeedsAttentionItemArchive"
  FOR SELECT
  USING ("orgId" = current_setting('app.current_org', true));

DROP POLICY "tenant_isolation" ON public."AttentionCommandArchive";
CREATE POLICY "tenant_isolation" ON public."AttentionCommandArchive"
  FOR SELECT
  USING ("orgId" = current_setting('app.current_org', true));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rls_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON public."AgentActionArchive" FROM rls_app;
    REVOKE INSERT, UPDATE, DELETE ON public."NeedsAttentionItemArchive" FROM rls_app;
    REVOKE INSERT, UPDATE, DELETE ON public."AttentionCommandArchive" FROM rls_app;
  END IF;
END
$$;

COMMIT;
