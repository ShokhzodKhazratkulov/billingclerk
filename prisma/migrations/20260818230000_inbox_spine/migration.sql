-- Agent Inbox rebuild, R2: the SPINE SCHEMA. Purely additive.
--
-- Seven new tenant-owned tables (InboxItem, InboxCommand, InboxCheckpoint,
-- InboxCheckpointWrite, InboxSignal, InboxBaseline, GraphSchedule), two
-- HAND-WRITTEN partial unique indexes on InboxItem, and four additive nullable
-- columns on AgentRun. NOTHING reads or writes any of it in this release: no
-- route, no cron, no producer. Rollback is `DROP TABLE` — nothing depends on
-- these tables yet.
--
-- Contract: docs/INBOX_CONTRACT.md (frozen C0) and its machine-readable half
-- src/lib/inbox/contract.ts (ITEM_STATES / TERMINAL_STATES / dedupeKey
-- formulas). src/lib/inbox/spine-schema.db.test.ts asserts, against a real
-- database, that the predicates below behave and that TERMINAL_STATES still
-- matches the literal text of this file.
--
-- Mirrors 20260811210000_trip_spine and 20260811160000_fleet_assets_foundation:
-- hand-written multi-table migration wrapped in BEGIN/COMMIT, RLS trio per
-- table, hand-written partial uniques Prisma cannot express.
--
-- ---------------------------------------------------------------------------
-- WHY THIS FILE IS HAND-WRITTEN AND NOT `prisma migrate dev`'s RAW OUTPUT
-- ---------------------------------------------------------------------------
-- MEASURED 2026-08-18 on a disposable Postgres 17 instance: running
-- `prisma migrate dev --create-only` against the UNMODIFIED tree (origin/main,
-- 816f81a7) already emits 101 lines of pre-existing drift — including
--   ALTER TABLE "LoadInspection" DROP CONSTRAINT ...
--   DROP INDEX "PaymentEvidence_identity_unique";
-- and 17 constraint/index RENAMEs. That drift is the price of every
-- hand-written index this repo deliberately owns (Prisma's schema file cannot
-- describe a partial unique, so its differ keeps proposing to delete them).
-- Shipping the generator's output verbatim would have DROPPED PaymentEvidence's
-- identity unique — the recon intake's dedupe — as a side effect of adding an
-- unrelated table. The additive statements below are exactly the generated
-- output MINUS that pre-existing drift set (diffed, not eyeballed), plus the
-- partial uniques and RLS blocks the generator cannot produce.
--
-- ---------------------------------------------------------------------------
-- AgentRun IS NOT RENAMED, ARCHIVED OR RECREATED
-- ---------------------------------------------------------------------------
-- Only four nullable columns are added. `health.ts` MEASURES liveness from
-- these rows; renaming the table restarts that clock at zero, so for the first
-- 14 days after cutover every baseline would read "insufficient sample" and
-- refuse to alarm — exactly the 2026-08-11 silent-drought failure the rebuild
-- exists to prevent. budgetExhausted is NULLABLE rather than DEFAULT false:
-- NULL means "budget accounting did not run for this row", which is a different
-- claim from "measured, and within budget" (C-5's NULL-is-never-0 rule applied
-- to a boolean).

BEGIN;

-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN     "budgetExhausted" BOOLEAN,
ADD COLUMN     "graphKey" TEXT,
ADD COLUMN     "itemsTouched" INTEGER,
ADD COLUMN     "threadId" TEXT;

-- CreateTable
CREATE TABLE "InboxItem" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "graphKey" TEXT NOT NULL,
    "graphVersion" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceAgent" TEXT NOT NULL,
    "sourceChannel" TEXT NOT NULL,
    "sourceClientId" TEXT,
    "sourceGrantId" TEXT,
    "kind" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "customerId" TEXT,
    "loadId" TEXT,
    "financialsId" TEXT,
    "evidenceId" TEXT,
    "proposedActionKey" TEXT,
    "proposedArgs" JSONB,
    "proposalHash" TEXT,
    "proposedBy" TEXT NOT NULL,
    "modelId" TEXT,
    "promptVersion" TEXT,
    "confidenceBand" TEXT,
    "exposureCents" INTEGER,
    "exposureBand" INTEGER NOT NULL DEFAULT 1,
    "exposureBasis" TEXT NOT NULL DEFAULT 'none',
    "exposureAt" TIMESTAMP(3),
    "priorityTier" TEXT NOT NULL DEFAULT 'Review',
    "priorityRank" INTEGER NOT NULL,
    "priorityAt" TIMESTAMP(3) NOT NULL,
    "businessDueAt" TIMESTAMP(3),
    "slaDueAt" TIMESTAMP(3),
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "staleFlaggedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "state" TEXT NOT NULL DEFAULT 'Open',
    "executionState" TEXT NOT NULL DEFAULT 'NotStarted',
    "blockedReason" TEXT,
    "suppressedUntil" TIMESTAMP(3),
    "suppressReason" TEXT,
    "sendLeaseExpiresAt" TIMESTAMP(3),
    "outcomeCode" TEXT,
    "outcomeRef" TEXT,
    "observedAt" TIMESTAMP(3),
    "observedState" JSONB,
    "outcomeVerifiedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "reopenedCount" INTEGER NOT NULL DEFAULT 0,
    "driftReason" TEXT,
    "sourceFingerprint" TEXT NOT NULL,
    "dedupeKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxCommand" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "actionKey" TEXT NOT NULL,
    "argsHash" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "expectedVersion" INTEGER NOT NULL,
    "expectedFingerprint" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "resumeCheckpointId" TEXT,
    "graphVersion" TEXT NOT NULL,
    "effectLocality" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Processing',
    "resultCode" TEXT,
    "resultJson" TEXT,
    "effectRef" TEXT,
    "providerAttemptRef" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "actorUserId" TEXT NOT NULL,
    "actorEmail" TEXT,
    "actorRole" TEXT,
    "actorChannel" TEXT NOT NULL,
    "actorClientId" TEXT,
    "actorGrantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxCheckpoint" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "checkpointNs" TEXT NOT NULL DEFAULT '',
    "checkpointId" TEXT NOT NULL,
    "parentCheckpointId" TEXT,
    "graphKey" TEXT NOT NULL,
    "graphVersion" TEXT NOT NULL,
    "serdeType" TEXT NOT NULL,
    "checkpointBytes" BYTEA NOT NULL,
    "metadataBytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboxCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxCheckpointWrite" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "checkpointNs" TEXT NOT NULL DEFAULT '',
    "checkpointId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "idx" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "serdeType" TEXT NOT NULL,
    "valueBytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboxCheckpointWrite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxSignal" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "streamKey" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "observedCount" INTEGER NOT NULL DEFAULT 0,
    "observedAmountCents" INTEGER,
    "zeroYieldCount" INTEGER NOT NULL DEFAULT 0,
    "scannedCandidates" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxBaseline" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "streamKey" TEXT NOT NULL,
    "weekdayBand" TEXT NOT NULL,
    "medianCount" INTEGER NOT NULL,
    "medianCents" INTEGER,
    "windowDays" INTEGER NOT NULL DEFAULT 14,
    "sampleDays" INTEGER NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxBaseline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GraphSchedule" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "graphKey" TEXT NOT NULL,
    "cadenceMinutes" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "lastRunId" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GraphSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InboxItem_orgId_state_priorityRank_exposureBand_exposureCen_idx" ON "InboxItem"("orgId", "state", "priorityRank", "exposureBand", "exposureCents" DESC, "priorityAt", "id");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_sourceAgent_state_priorityRank_idx" ON "InboxItem"("orgId", "sourceAgent", "state", "priorityRank");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_customerId_state_priorityRank_idx" ON "InboxItem"("orgId", "customerId", "state", "priorityRank");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_loadId_state_priorityRank_idx" ON "InboxItem"("orgId", "loadId", "state", "priorityRank");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_kind_state_priorityRank_idx" ON "InboxItem"("orgId", "kind", "state", "priorityRank");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_executionState_sendLeaseExpiresAt_idx" ON "InboxItem"("orgId", "executionState", "sendLeaseExpiresAt");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_state_suppressedUntil_idx" ON "InboxItem"("orgId", "state", "suppressedUntil");

-- CreateIndex
CREATE INDEX "InboxItem_orgId_updatedAt_idx" ON "InboxItem"("orgId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboxItem_orgId_id_key" ON "InboxItem"("orgId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InboxItem_orgId_threadId_key" ON "InboxItem"("orgId", "threadId");

-- CreateIndex
CREATE INDEX "InboxCommand_orgId_itemId_createdAt_idx" ON "InboxCommand"("orgId", "itemId", "createdAt");

-- CreateIndex
CREATE INDEX "InboxCommand_orgId_status_updatedAt_idx" ON "InboxCommand"("orgId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "InboxCommand_orgId_status_dispatchedAt_idx" ON "InboxCommand"("orgId", "status", "dispatchedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboxCommand_orgId_id_key" ON "InboxCommand"("orgId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InboxCommand_orgId_requestId_key" ON "InboxCommand"("orgId", "requestId");

-- CreateIndex
CREATE INDEX "InboxCheckpoint_orgId_threadId_checkpointNs_createdAt_idx" ON "InboxCheckpoint"("orgId", "threadId", "checkpointNs", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "InboxCheckpoint_orgId_createdAt_idx" ON "InboxCheckpoint"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboxCheckpoint_orgId_threadId_checkpointNs_checkpointId_key" ON "InboxCheckpoint"("orgId", "threadId", "checkpointNs", "checkpointId");

-- CreateIndex
CREATE INDEX "InboxCheckpointWrite_orgId_threadId_checkpointNs_checkpoint_idx" ON "InboxCheckpointWrite"("orgId", "threadId", "checkpointNs", "checkpointId");

-- CreateIndex
CREATE UNIQUE INDEX "InboxCheckpointWrite_orgId_threadId_checkpointNs_checkpoint_key" ON "InboxCheckpointWrite"("orgId", "threadId", "checkpointNs", "checkpointId", "taskId", "idx");

-- CreateIndex
CREATE INDEX "InboxSignal_orgId_streamKey_bucketStart_idx" ON "InboxSignal"("orgId", "streamKey", "bucketStart" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "InboxSignal_orgId_streamKey_bucketStart_key" ON "InboxSignal"("orgId", "streamKey", "bucketStart");

-- CreateIndex
CREATE UNIQUE INDEX "InboxBaseline_orgId_streamKey_weekdayBand_key" ON "InboxBaseline"("orgId", "streamKey", "weekdayBand");

-- CreateIndex
CREATE INDEX "GraphSchedule_orgId_enabled_nextRunAt_idx" ON "GraphSchedule"("orgId", "enabled", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "GraphSchedule_orgId_graphKey_key" ON "GraphSchedule"("orgId", "graphKey");

-- AddForeignKey
ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxCommand" ADD CONSTRAINT "InboxCommand_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- COMPOSITE, ON DELETE RESTRICT. PostgreSQL referential-integrity checks always
-- run with row security DISABLED, so a single-column FK to InboxItem would be
-- satisfiable ACROSS TENANTS (20260811210000_trip_spine's rationale, verbatim).
-- RESTRICT because an item with decision history is retained, exactly as
-- AttentionCommand → NeedsAttentionItem does today (schema.prisma:3450-3452).
ALTER TABLE "InboxCommand" ADD CONSTRAINT "InboxCommand_orgId_itemId_fkey" FOREIGN KEY ("orgId", "itemId") REFERENCES "InboxItem"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxCheckpoint" ADD CONSTRAINT "InboxCheckpoint_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxCheckpointWrite" ADD CONSTRAINT "InboxCheckpointWrite_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxSignal" ADD CONSTRAINT "InboxSignal_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxBaseline" ADD CONSTRAINT "InboxBaseline_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphSchedule" ADD CONSTRAINT "GraphSchedule_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===========================================================================
-- EXPOSURE COHERENCE CHECK (hand-written — Prisma cannot declare a CHECK)
-- ===========================================================================
-- exposureBand is a MATERIALISED sort band (0 = priced, 1 = unpriced) that
-- exists only so the composite ranking index carries the whole sort key without
-- a functional expression and without Postgres's `ORDER BY … DESC` putting
-- NULLs first (C-1). Being materialised, it can DISAGREE with the value it
-- summarises: a repricer that writes exposureCents and forgets exposureBand
-- (or the reverse) leaves a priced item sorting in the unpriced band, or — far
-- worse — an UNPRICED item sorting as though it carried a real dollar figure at
-- the top of the owner's queue. Nothing else in the schema ties the two
-- together, and the failure is silent by construction: both columns are
-- individually valid.
--
-- So the invariant is enforced by the database, in the only release where it is
-- free (the table is empty and has no writer):
--   exposureCents IS NULL  <=>  exposureBand = 1   (unpriced)
--   exposureCents IS NOT NULL <=> exposureBand = 0 (priced)
-- Any other band value is rejected outright, which also pins the vocabulary.
-- The C-5 rule this protects: NULL means "no exposure is derivable" and is a
-- FINDING; it must never be laundered into a 0 or into a priced-looking row.
ALTER TABLE "InboxItem"
  ADD CONSTRAINT "InboxItem_exposure_band_coherent"
  CHECK (("exposureCents" IS NULL) = ("exposureBand" = 1));

-- ===========================================================================
-- THE TWO HAND-WRITTEN PARTIAL UNIQUES (Prisma @@unique cannot express a WHERE)
-- ===========================================================================
-- Precedents, both on AgentAction and both still live:
--   20260711030000_verify_card_unique/migration.sql:28-30
--     ("orgId","entityId","actionType") WHERE status='Proposed' AND agent='money-verify'
--   20260804010000_mcp_phase1_propose_dedupe/migration.sql:71-74
--     ("orgId","agent","dedupeKey") WHERE "dedupeKey" IS NOT NULL AND status='Proposed'
-- These two indexes REPLACE both of those rules on the new spine, and they are
-- the ONLY dedupe the spine has — there is no projection layer left to catch a
-- duplicate downstream.
--
-- WHY `state <> 'Resolved'` AND NOT AN EXPLICIT `state IN (...)` LIST.
-- Design B argued for an IN-list on C-1 grounds. That advice is right when the
-- EXCLUDED set is the growing one; it is backwards here. The states that must
-- HOLD an item's slot are the growing set (Open, Processing, Escalated,
-- Blocked, Suppressed, and whatever is added next); the terminal set is exactly
-- one value.
--   * An IN-list that forgets a newly added NON-terminal state SILENTLY permits
--     a duplicate card — the 68/88 hiding failure returning inverted, invisible.
--   * A `<>` predicate that forgets a newly added TERMINAL state merely holds a
--     slot too long, which surfaces as a MISSING card and gets reported.
-- Choose the loud failure. The one-value terminal list is PINNED in code
-- (src/lib/inbox/contract.ts TERMINAL_STATES) and spine-schema.db.test.ts reads
-- THIS FILE'S TEXT and asserts both predicates still say `<> 'Resolved'`, so
-- adding a second terminal state cannot land without moving both together.
--
-- SLOT-HOLDING IS THE POINT OF THE SNOOZE. A Suppressed (snoozed) row keeps its
-- slot: if it released it, the next intake cycle would re-create the identical
-- card and the snooze would be a no-op — the exact behaviour that produced the
-- 68/88 dismissed-card purge.
--
-- SAFETY: both tables are created in this same migration, so no pre-existing
-- row can collide.

-- One OPEN card per (org, producing agent, semantic dedupe key).
-- `sourceAgent` is an index COLUMN, not a predicate literal, so a future agent
-- gets its own key namespace with no migration (AgentAction.agent's rationale,
-- schema.prisma:2585-2591). orgId LEADS the key and must never be dropped: a
-- unique index is enforced BELOW the RLS floor, so a tenant-less key leaks
-- existence across tenants. `dedupeKey IS NOT NULL` keeps producers that do not
-- declare a key (none today, by contract) unconstrained rather than collapsed
-- into one slot; NULLS NOT DISTINCT is deliberately absent for the same reason.
CREATE UNIQUE INDEX "InboxItem_open_dedupe_unique"
  ON "InboxItem"("orgId", "sourceAgent", "dedupeKey")
  WHERE "dedupeKey" IS NOT NULL AND "state" <> 'Resolved';

-- One OPEN card per (org, source object). PARTIAL, NOT the full
-- @@unique([orgId, sourceType, sourceId]) that NeedsAttentionItem carries
-- (schema.prisma:3407). That full unique is safe there only because sourceId is
-- an AgentAction id — a row already deduped by a partial index. On THIS spine
-- sourceId is frequently a DOMAIN id (a Financials id), so a full unique would
-- mean an invoice that once produced a resolved item could NEVER produce
-- another one. That is C-1 verbatim: every unique on a table with terminal
-- states must be partial (settlement-void precedent).
CREATE UNIQUE INDEX "InboxItem_open_source_unique"
  ON "InboxItem"("orgId", "sourceType", "sourceId")
  WHERE "state" <> 'Resolved';

-- ===========================================================================
-- ROW LEVEL SECURITY — one block per new table
-- ===========================================================================
-- Copied from 20260804120000_needs_attention_phase1/migration.sql:200-216.
-- FORCE + a tenant_isolation policy (rls-coverage asserts FORCE and policy
-- presence; rls-behavior asserts the policy actually denies cross-tenant work).
-- No explicit GRANT here: the runtime role's table privileges are granted
-- outside migrations, and an explicit GRANT would break `prisma migrate dev`'s
-- shadow database, which has no rls_app role.
--
-- All seven tables are tenant-owned and NOT bootstrap-exempt: nothing here has
-- to be read before an organization is known. The checkpoint pair matters most
-- — a vendor-shaped checkpoint table with no orgId column would be invisible to
-- the orgId-driven half of rls-coverage.test.ts, which is why every checkpoint
-- row carries orgId and is policied like any other tenant table.

ALTER TABLE public."InboxItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InboxItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InboxItem"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InboxCommand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InboxCommand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InboxCommand"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InboxCheckpoint" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InboxCheckpoint" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InboxCheckpoint"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InboxCheckpointWrite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InboxCheckpointWrite" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InboxCheckpointWrite"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InboxSignal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InboxSignal" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InboxSignal"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InboxBaseline" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InboxBaseline" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InboxBaseline"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."GraphSchedule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GraphSchedule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GraphSchedule"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
