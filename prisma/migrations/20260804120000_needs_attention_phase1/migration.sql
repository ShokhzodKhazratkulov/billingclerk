-- Needs Attention, Phase 1: additive schema only.
--
-- Three tenant-owned tables behind default-off feature flags. No projection
-- writer, no read surface, and no decision path ships in this migration — the
-- plan's Phase 1 is deliberately schema + pure contracts (section 15).
--
-- Ordered after 20260804010000_mcp_phase1_propose_dedupe, which is applied in
-- production; Phase 1's hard gate requires exactly one MCP dedupe key/index in
-- the ancestry, and this migration must not duplicate it.
--
-- OutboundSendAttempt is DEFERRED to a Phase 4 prerequisite migration (plan
-- section 6.5) so read-only phases do not carry an unused provider table.
BEGIN;

-- One row per piece of work a person still needs to decide. This is a
-- PROJECTION of a specialist source, never the effect ledger.
CREATE TABLE public."NeedsAttentionItem" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "sourceAgent" TEXT NOT NULL,
  -- WHICH credential produced this row. C-19: attribution for a delegated
  -- credential must exist BEFORE that credential can write, because it cannot
  -- be reconstructed afterwards. No FK on client/grant: revoking a grant must
  -- not erase evidence of what it did (same rationale as McpGrant."clientId").
  "sourceChannel" TEXT NOT NULL,
  "sourceClientId" TEXT,
  "sourceGrantId" TEXT,
  "kind" TEXT NOT NULL,
  "actionType" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "customerId" TEXT,
  "loadId" TEXT,
  "reasonCode" TEXT NOT NULL,
  "sourceStatus" TEXT NOT NULL,
  "sourceFingerprint" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'Open',
  "executionState" TEXT NOT NULL DEFAULT 'NotStarted',
  "decisionClass" TEXT,
  "evidenceGrade" TEXT,
  "policyVersion" TEXT,
  "priorityTier" TEXT NOT NULL DEFAULT 'Review',
  "priorityRank" INTEGER NOT NULL,
  "priorityAt" TIMESTAMP(3) NOT NULL,
  "businessDueAt" TIMESTAMP(3),
  "slaDueAt" TIMESTAMP(3),
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "blockedReason" TEXT,
  "outcomeCode" TEXT,
  "outcomeRef" TEXT,
  "outcomeVerifiedAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NeedsAttentionItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NeedsAttentionItem_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- An MCP-originated row must carry its credential; a web/agent row must not
  -- claim one. Enforced in the database because the projection writer is not
  -- the only future path to this table.
  CONSTRAINT "NeedsAttentionItem_sourceChannel_check"
    CHECK ("sourceChannel" IN ('agent', 'web', 'telegram', 'mcp')),
  CONSTRAINT "NeedsAttentionItem_mcp_attribution_check"
    CHECK (
      ("sourceChannel" <> 'mcp' AND "sourceClientId" IS NULL AND "sourceGrantId" IS NULL)
      OR
      ("sourceChannel" = 'mcp' AND "sourceClientId" IS NOT NULL AND "sourceGrantId" IS NOT NULL)
    )
);

-- Composite tenant key: AttentionCommand's foreign key references (orgId, id)
-- rather than id alone, so a command can never point at another tenant's item.
CREATE UNIQUE INDEX "NeedsAttentionItem_orgId_id_key"
  ON public."NeedsAttentionItem"("orgId", "id");

-- Every source identity maps to at most one projection (Phase 1 hard gate).
CREATE UNIQUE INDEX "NeedsAttentionItem_orgId_sourceType_sourceId_key"
  ON public."NeedsAttentionItem"("orgId", "sourceType", "sourceId");

-- Keyset pagination reads (orgId, state, priorityRank, priorityAt, createdAt, id)
-- in exactly this order; the tie-breaking id keeps the cursor total.
CREATE INDEX "NeedsAttentionItem_queue_idx"
  ON public."NeedsAttentionItem"("orgId", "state", "priorityRank", "priorityAt", "createdAt", "id");
CREATE INDEX "NeedsAttentionItem_kind_queue_idx"
  ON public."NeedsAttentionItem"("orgId", "kind", "state", "priorityRank", "priorityAt", "createdAt", "id");
CREATE INDEX "NeedsAttentionItem_agent_queue_idx"
  ON public."NeedsAttentionItem"("orgId", "sourceAgent", "state", "priorityRank", "priorityAt", "createdAt", "id");
CREATE INDEX "NeedsAttentionItem_customer_idx"
  ON public."NeedsAttentionItem"("orgId", "customerId", "state", "priorityRank");
CREATE INDEX "NeedsAttentionItem_load_idx"
  ON public."NeedsAttentionItem"("orgId", "loadId", "state", "priorityRank");
CREATE INDEX "NeedsAttentionItem_updatedAt_idx"
  ON public."NeedsAttentionItem"("orgId", "updatedAt");

-- The idempotency receipt for one human decision.
CREATE TABLE public."AttentionCommand" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "expectedVersion" INTEGER NOT NULL,
  "expectedFingerprint" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'Processing',
  "resultCode" TEXT,
  "resultJson" TEXT,
  "providerAttemptRef" TEXT,
  "dispatchedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "reconciledAt" TIMESTAMP(3),
  "actorUserId" TEXT NOT NULL,
  "actorEmail" TEXT,
  "actorRole" TEXT,
  -- NOT NULL by design: a decision path that cannot name its channel must fail
  -- on a constraint, not write a NULL that later reads as a web decision.
  "actorChannel" TEXT NOT NULL,
  "actorClientId" TEXT,
  "actorGrantId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AttentionCommand_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AttentionCommand_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- RESTRICT, not cascade: an item that carries decision history is retained.
  -- Tenant-safe: the FK is on the composite (orgId, itemId), so a command can
  -- never reference an item belonging to a different organization.
  CONSTRAINT "AttentionCommand_item_fkey"
    FOREIGN KEY ("orgId", "itemId") REFERENCES public."NeedsAttentionItem"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AttentionCommand_status_check"
    CHECK ("status" IN ('Processing', 'Succeeded', 'Failed', 'Unknown', 'Reconciled', 'Rejected')),
  CONSTRAINT "AttentionCommand_actorChannel_check"
    CHECK ("actorChannel" IN ('web', 'telegram', 'mcp')),
  CONSTRAINT "AttentionCommand_mcp_attribution_check"
    CHECK (
      ("actorChannel" <> 'mcp' AND "actorClientId" IS NULL AND "actorGrantId" IS NULL)
      OR
      ("actorChannel" = 'mcp' AND "actorClientId" IS NOT NULL AND "actorGrantId" IS NOT NULL)
    ),
  -- 8 KiB bound enforced in the database as well as in Zod. octet_length
  -- measures BYTES; a multi-byte payload must not slip past a character count.
  -- resultJson is a bounded receipt, never an effect ledger.
  CONSTRAINT "AttentionCommand_resultJson_size_check"
    CHECK ("resultJson" IS NULL OR octet_length("resultJson") <= 8192)
);

-- Composite tenant key for the Phase 4 provider-attempt relation.
CREATE UNIQUE INDEX "AttentionCommand_orgId_id_key"
  ON public."AttentionCommand"("orgId", "id");

-- Idempotency: the same tenant + requestId returns the original receipt.
CREATE UNIQUE INDEX "AttentionCommand_orgId_requestId_key"
  ON public."AttentionCommand"("orgId", "requestId");

CREATE INDEX "AttentionCommand_item_idx"
  ON public."AttentionCommand"("orgId", "itemId", "createdAt");
CREATE INDEX "AttentionCommand_status_idx"
  ON public."AttentionCommand"("orgId", "status", "updatedAt");

-- Observed specialist execution. Health is MEASURED from these rows; it is
-- never inferred from the presence of configuration or UI.
CREATE TABLE public."AgentRun" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "agent" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "heartbeatAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "errorCode" TEXT,
  "correlationId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AgentRun_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AgentRun_status_check"
    CHECK ("status" IN ('Running', 'Succeeded', 'Failed', 'Partial', 'Skipped'))
);

CREATE INDEX "AgentRun_agent_idx" ON public."AgentRun"("orgId", "agent", "startedAt");
CREATE INDEX "AgentRun_status_idx" ON public."AgentRun"("orgId", "status", "startedAt");

-- FORCE + tenant_isolation, house shape (rls-coverage asserts FORCE and policy
-- presence; rls-behavior asserts the policy actually denies cross-tenant work).
-- No explicit GRANT here: the runtime role's table privileges are granted
-- outside migrations, and an explicit GRANT would break `prisma migrate dev`'s
-- shadow database, which has no rls_app role.
--
-- All three tables are tenant-owned and NOT bootstrap-exempt: unlike McpGrant,
-- nothing here has to be read before an organization is known.
ALTER TABLE public."NeedsAttentionItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."NeedsAttentionItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."NeedsAttentionItem"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."AttentionCommand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AttentionCommand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."AttentionCommand"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."AgentRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AgentRun" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."AgentRun"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
