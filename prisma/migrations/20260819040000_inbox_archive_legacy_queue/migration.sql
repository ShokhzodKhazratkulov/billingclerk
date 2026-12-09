-- R11 — THE FLIP: freeze the legacy queue as an ARCHIVE, by RENAME.
--
-- Owner ruling D9 (docs/INBOX_CONTRACT.md §9): "ARCHIVE BY RENAME … Never a
-- backfill: a backfill has to rewrite requestId/resultCode to fit the new unique
-- key — i.e. edit the idempotency keys of past money decisions. Rename preserves
-- rows, FK and policies with zero transformation and reverses in seconds."
--
-- WHAT `ALTER TABLE … RENAME TO` CARRIES, AND WHY THAT IS THE WHOLE ARGUMENT.
-- Postgres renames the RELATION; every dependent object follows it by OID, not
-- by name:
--   · row-level security is a property of the relation → ENABLE/FORCE RLS and
--     the `tenant_isolation` policy survive untouched (D13: the archive stays
--     tenant-isolated UNCONDITIONALLY — an archive read path that drops RLS is a
--     cross-tenant read of every money decision ever made);
--   · foreign keys survive, including `AttentionCommand.item →
--     NeedsAttentionItem(orgId, id) ON DELETE RESTRICT`, because both ends are
--     renamed in this one transaction;
--   · indexes and constraints survive with their OLD NAMES (Postgres does NOT
--     rename them with the table). That is deliberate and it is why the names
--     below are the pre-rename ones — renaming them too would be churn with no
--     benefit, and the R11 migration-shape test asserts the CURRENT names so a
--     future reader can never be surprised by them.
--
-- `AgentRun` IS NOT RENAMED. Health is MEASURED from those rows and a rename
-- restarts the liveness clock at zero — for 14 days after cutover every baseline
-- would read "insufficient sample" and refuse to alarm, which is exactly the
-- 2026-08-11 intake-outage failure mode the whole program exists to prevent
-- (contract §8, plan §1.1).

BEGIN;

ALTER TABLE public."AttentionCommand"   RENAME TO "AttentionCommandArchive";
ALTER TABLE public."NeedsAttentionItem" RENAME TO "NeedsAttentionItemArchive";
ALTER TABLE public."AgentAction"        RENAME TO "AgentActionArchive";

-- THE FREEZE. Reads stay (the archive is history a human may need to look at);
-- writes are revoked, so "no writer exists in the code" is enforced by the
-- database rather than by everyone remembering.
--
-- WRAPPED IN A ROLE-EXISTENCE GUARD, and this is not defensive noise: the
-- migration precedent this repo already set
-- (20260804120000_needs_attention_phase1/migration.sql:190-197) is that RLS
-- GRANTs are managed OUTSIDE migrations precisely because
-- `prisma migrate dev`'s SHADOW DATABASE HAS NO `rls_app` ROLE — an
-- unconditional REVOKE would abort every future `migrate dev` on this repo with
-- `role "rls_app" does not exist`. The DO block makes the statement a no-op
-- there and a real revocation in every environment that has the role.
--
-- REVOKE, not a trigger: a REVOKE cannot be bypassed by a `$executeRaw`, and it
-- fails the write LOUDLY at the privilege layer rather than silently swallowing
-- it. INSERT/UPDATE/DELETE only — TRUNCATE and DROP are owner privileges the app
-- role never had.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rls_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON public."AgentActionArchive"        FROM rls_app;
    REVOKE INSERT, UPDATE, DELETE ON public."NeedsAttentionItemArchive" FROM rls_app;
    REVOKE INSERT, UPDATE, DELETE ON public."AttentionCommandArchive"   FROM rls_app;
  END IF;
END
$$;

-- R11 — the reply→card pointer, renamed in MEANING rather than in place.
--
-- `BrokerReply.agentActionId` keeps pointing at what it always pointed at: rows
-- that now live in `AgentActionArchive`. Rewriting that column to hold
-- `InboxItem` ids would destroy the only link from a reply to its pre-flip
-- decision history (D8). So the new pointer is a NEW nullable column, and the
-- two coexist: NULL `inboxItemId` means "this reply predates the flip; its card
-- is in the archive".
ALTER TABLE public."BrokerReply" ADD COLUMN "inboxItemId" TEXT;

COMMIT;
