-- Web operations inbox — per-user read cursor for driver↔dispatch threads.
--
-- WHY: OperationsConversation/OperationsMessage have shipped since
-- 20260727233000_mobile_operations_phase6, but only the native app reads them
-- and NOTHING has ever modelled "unread". The web office inbox needs one, and
-- it cannot be a flag on the conversation: several dispatchers watch the same
-- thread, so "read" is a fact about a PERSON. One row per
-- (org, conversation, user) holding that person's cursor.
--
-- PURELY ADDITIVE (C-65 expand/contract): one new table. Nothing is dropped,
-- renamed or altered, so the currently-promoted client — which selects every
-- scalar of every model it knows by name — is unaffected by this migration
-- landing before the bundle that reads the table. No contract window is opened
-- and none needs to close.
--
-- `prisma migrate dev --create-only` output was DISCARDED for the reason the
-- 20260909120000_pti_v2_prior_review header records: the generator emits ~60
-- unrelated RenameIndex/RenameForeignKey statements, cosmetic drift left by the
-- squashed baseline that has nothing to do with this change. This file is
-- hand-written to contain only the real change, then applied and verified with
-- `prisma migrate deploy` against the local PostgreSQL 18 gate database
-- (C-66: production's major).
BEGIN;

-- Bounded lock wait. This migration takes an ACCESS EXCLUSIVE lock on
-- OperationsConversation and UserOrganization for its composite FKs, and reads
-- both for the backfill at the end. With no ceiling, one long transaction on
-- either table parks the deploy behind it AND queues every request that arrives
-- after us on the same lock — the classic migration-induced outage. 5s fails
-- the deploy loudly instead, and a failed deploy is simply re-run.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'operations conversation read migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."OperationsConversationRead" (
  "id"             TEXT NOT NULL,
  "orgId"          TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  -- The PERSON whose cursor this is. Not a Driver: the native side has no
  -- unread model, and a driver's own read state is not what this table answers.
  "userId"         TEXT NOT NULL,
  -- Server-minted at the moment the thread was opened. A message created at or
  -- before this instant is read for this user; a later one is not.
  "lastReadAt"     TIMESTAMP(3) NOT NULL,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,

  CONSTRAINT "OperationsConversationRead_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OperationsConversationRead_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- COMPOSITE, same-tenant FK exactly like OperationsMessage's: PostgreSQL FK
  -- checks BYPASS RLS, so a single-column conversationId could otherwise be
  -- satisfied by another tenant's conversation row.
  CONSTRAINT "OperationsConversationRead_orgId_conversationId_fkey"
    FOREIGN KEY ("orgId", "conversationId") REFERENCES public."OperationsConversation"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- The cursor belongs to a MEMBERSHIP, not to a global User: it dies with the
  -- membership and a cursor for a non-member is unrepresentable. Mirrors
  -- GmailMessageReadReceipt's membership FK.
  CONSTRAINT "OperationsConversationRead_userId_orgId_fkey"
    FOREIGN KEY ("userId", "orgId") REFERENCES public."UserOrganization"("userId", "orgId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

-- One cursor per person per thread. Not partial: this table has no void /
-- soft-delete / tombstone state for a terminal row to collide with (C-1.2), so
-- a full unique index is the correct constraint — and it is what the read/write
-- path upserts on.
CREATE UNIQUE INDEX "OperationsConversationRead_orgId_conversationId_userId_key"
  ON public."OperationsConversationRead"("orgId", "conversationId", "userId");
-- The unread-count join reads every cursor one user holds in one org.
CREATE INDEX "OperationsConversationRead_orgId_userId_idx"
  ON public."OperationsConversationRead"("orgId", "userId");

-- RLS on every tenant table (rls-coverage.test.ts enforces). No explicit GRANT
-- needed — ALTER DEFAULT PRIVILEGES already covers rls_app on new owner-created
-- tables (docs/RLS_ACTIVATION.md §1; the 20260909120000_pti_v2_prior_review and
-- 20260806010000_pti_dvir_foundation precedents). This table is created by the
-- same migration role as those, in the same schema, so the same reasoning holds.
ALTER TABLE public."OperationsConversationRead" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OperationsConversationRead" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."OperationsConversationRead"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- SEED EVERY EXISTING THREAD AS READ, AT CUTOVER.
--
-- Without this, "no cursor row" means "-infinity" in the unread predicate, so
-- the day this ships every office user's badge shows the org's ENTIRE message
-- history as unread — measured at 30,301 on a 30k-message org. A badge nobody
-- can ever clear by working is not a signal, and the first thing an operator
-- learns is to ignore it.
--
-- CURRENT_TIMESTAMP is the transaction start, which is exactly right here: the
-- claim being recorded is "everything that exists at cutover has been seen",
-- and the app-level cursor takes over from the next message onwards. This is
-- the ONE place a wall clock is the correct cursor value, because there is no
-- operator read to model — it is a migration-time declaration.
--
-- Scoped to the roles that can actually open the surface
-- (OPERATIONS_INBOX_VIEW_ROLES in src/lib/operations-inbox/contract.ts); a
-- driver/accountant/readonly membership gets no row because it can never reach
-- a thread to read it. ON CONFLICT DO NOTHING keeps the statement re-runnable
-- and makes it a no-op against a database where the app has already written
-- cursors.
--
-- gen_random_uuid() is core PostgreSQL since 13 (verified on the PG 18.6 gate
-- database), so this needs no extension; the app mints the same shape with
-- randomUUID() for its own raw insert.
INSERT INTO public."OperationsConversationRead"
  ("id", "orgId", "conversationId", "userId", "lastReadAt", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, c."orgId", c."id", u."userId",
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM public."OperationsConversation" c
  JOIN public."UserOrganization" u
    ON  u."orgId"  = c."orgId"
    AND u."status" = 'active'
    AND u."role" IN ('owner', 'admin', 'dispatcher')
ON CONFLICT DO NOTHING;

COMMIT;
