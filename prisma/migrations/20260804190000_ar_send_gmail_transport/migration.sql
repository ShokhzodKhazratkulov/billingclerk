-- R2 fix: move AR collections dunning onto the Gmail send substrate, and make
-- the recovery path read EVIDENCE instead of assuming.
--
-- Additive only. No backfill, no data repair, no historical correction arm: the
-- defect has never fired in production (measured 2026-08-04 — DunningEvent holds
-- 3 rows, all 'skipped-untrusted-email'; 'sent' and 'bounced' were never written;
-- 0 AgentAction rows are in 'Sending'). The ledger is clean, so the two CHECK
-- constraints below validate against live data on the first try.
--
-- THIS MIGRATION MUST SHIP IN THE SAME PR AND THE SAME DEPLOY AS THE WRITER
-- CHANGE. DunningEvent_outcome_check rejects 'sent'/'bounced', which is exactly
-- what the pre-fix execute.ts writes; merging the migration alone would make
-- every AR send fail at the database.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The unattended-send authorization record.
-- ---------------------------------------------------------------------------
-- One row per org (see the unique index below): AR never enumerates mailboxes,
-- so there is no first-Active heuristic to get wrong. Enabling this row grants an
-- unattended, irreversible, customer-facing capability, so the granting actor is
-- snapshotted immutably and re-verified against live membership before every send.
CREATE TABLE public."ArSendAuthorization" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  -- Immutable actor snapshot, deliberately NOT a membership FK: removing and
  -- re-adding a member must not erase who authorized unattended sending (same
  -- rationale as GmailSendAttempt."userId").
  "authorizedByUserId" TEXT NOT NULL,
  "authorizedByEmail" TEXT NOT NULL,
  "authorizedByRole" TEXT NOT NULL,
  "authorizedAt" TIMESTAMP(3) NOT NULL,
  "settingsVersion" INTEGER NOT NULL DEFAULT 1,
  "consecutiveUnknownSends" INTEGER NOT NULL DEFAULT 0,
  "attentionCode" TEXT,
  "attentionAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ArSendAuthorization_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ArSendAuthorization_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- NO ACTION, not RESTRICT. Both refuse an explicit DELETE of a GmailConnection
  -- that AR is authorized on — the guarantee that stops a mailbox being deleted
  -- out from under the send ledger, which is what makes reconcile's
  -- absent-attempt-row => "not-sent" arm sound. But RESTRICT is checked
  -- IMMEDIATELY while NO ACTION defers to end-of-statement: on
  -- DELETE FROM "Organization" the cascade reaches GmailConnection and
  -- ArSendAuthorization in unspecified sibling order, so RESTRICT would abort a
  -- legitimate org delete when the connection happens to go first. Deferred
  -- checking gives identical protection with no sibling-order hazard.
  -- Composite (orgId, gmailConnectionId): a tenant can never authorize another
  -- tenant's mailbox.
  CONSTRAINT "ArSendAuthorization_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId") REFERENCES public."GmailConnection"("orgId", "id")
    ON DELETE NO ACTION ON UPDATE CASCADE,
  CONSTRAINT "ArSendAuthorization_unknown_streak_nonnegative"
    CHECK ("consecutiveUnknownSends" >= 0)
);

-- ONE authorization per org. This is what removes mailbox selection from the
-- agent entirely: there is nothing to choose between.
CREATE UNIQUE INDEX "ArSendAuthorization_org_key"
  ON public."ArSendAuthorization"("orgId");
CREATE INDEX "ArSendAuthorization_org_enabled_idx"
  ON public."ArSendAuthorization"("orgId", "enabled");

-- ---------------------------------------------------------------------------
-- 2. The in-flight send lease on the claim.
-- ---------------------------------------------------------------------------
-- Nullable and additive: existing rows (production: 0 in 'Sending') read as
-- immediately recoverable, which is correct for a claim made by a build that had
-- no lease to renew.
ALTER TABLE public."AgentAction" ADD COLUMN "sendLeaseExpiresAt" TIMESTAMP(3);

-- ---------------------------------------------------------------------------
-- 3. Provider evidence on the dunning ledger.
-- ---------------------------------------------------------------------------
-- All nullable, no backfill. gmailMessageId/gmailThreadId are Gmail's own ids
-- from the send response body; "messageId" is left alone and remains the
-- Resend/RFC822 anchor (different namespaces — conflating them would be a fresh
-- C-1).
ALTER TABLE public."DunningEvent" ADD COLUMN "sendAttemptId" TEXT;
ALTER TABLE public."DunningEvent" ADD COLUMN "gmailMessageId" TEXT;
ALTER TABLE public."DunningEvent" ADD COLUMN "gmailThreadId" TEXT;
ALTER TABLE public."DunningEvent" ADD COLUMN "errorCode" TEXT;

-- The vocabulary, enforced by the DATABASE. The column's comment already claimed
-- "validated app-side" and the app-side validation was exactly what was wrong
-- (C-1). 'sent' is renamed to 'accepted' (acceptance is not delivery — plan §9)
-- and 'bounced' is deleted: it promised "a hard bounce came back", no DSN handler
-- ever existed, and it was never written. Both names stay RESERVED — re-adding
-- either needs a migration and a real provider signal.
ALTER TABLE public."DunningEvent" ADD CONSTRAINT "DunningEvent_outcome_check"
  CHECK ("outcome" IN (
    'accepted',
    'unknown',
    'failed',
    'not-sent',
    'skipped-no-email',
    'skipped-untrusted-email',
    'recorded'
  ));

-- No row may claim the provider accepted an email without carrying the provider's
-- own ids. This is the third and strongest of the three layers that keep
-- 'accepted' honest (the others are the discriminated FinalizeInput union and the
-- fact that exactly three expressions in the tree evaluate to 'accepted', each
-- reachable only where Gmail's response body yielded a non-empty id AND threadId).
-- A future writer that reproduces the R2 defect gets a Postgres error, not a
-- silent lie. Scoped to channel='email' so the level-4 call-note ('recorded' on
-- 'telegram-digest') is unaffected.
ALTER TABLE public."DunningEvent" ADD CONSTRAINT "DunningEvent_accepted_evidence_check"
  CHECK (
    "outcome" <> 'accepted'
    OR "channel" <> 'email'
    OR ("gmailMessageId" IS NOT NULL AND "gmailThreadId" IS NOT NULL)
  );

-- ---------------------------------------------------------------------------
-- 4. RLS.
-- ---------------------------------------------------------------------------
-- FORCE + tenant_isolation, house shape (rls-coverage asserts FORCE and policy
-- presence structurally; rls-behavior asserts the policy actually denies
-- cross-tenant work). No explicit GRANT here: the runtime role's table privileges
-- are granted outside migrations, and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.
--
-- ArSendAuthorization is tenant-owned and NOT bootstrap-exempt: nothing about it
-- has to be read before an organization is known.
ALTER TABLE public."ArSendAuthorization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ArSendAuthorization" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ArSendAuthorization"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
