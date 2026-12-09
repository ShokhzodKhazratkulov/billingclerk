-- MCP Phase 1: durable connector action intents over the canonical Inbox spine.
-- The connector may point at an existing InboxItem, but it cannot create a card
-- or mutate producer-owned proposal fields. InboxCommand remains the only effect
-- receipt and executeInboxAction remains the only effect path.

BEGIN;

CREATE TABLE "McpInboxProposal" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "actionKey" TEXT NOT NULL,
    "actionVersion" INTEGER NOT NULL,
    "actionArgs" JSONB NOT NULL,
    "argsHash" TEXT NOT NULL,
    "reasoning" TEXT NOT NULL,
    "expectedVersion" INTEGER NOT NULL,
    "expectedFingerprint" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Proposed',
    "commandId" TEXT,
    "resultCode" TEXT,
    "completedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "actorUserId" TEXT NOT NULL,
    "actorEmail" TEXT,
    "actorRole" TEXT,
    "actorChannel" TEXT NOT NULL,
    "actorClientId" TEXT NOT NULL,
    "actorGrantId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedByClientId" TEXT,
    "decidedByGrantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpInboxProposal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "McpInboxProposal_status_check"
      CHECK ("status" IN ('Proposed', 'Completed', 'Superseded')),
    CONSTRAINT "McpInboxProposal_identity_check"
      CHECK (
        "actionVersion" > 0
        AND "expectedVersion" > 0
        AND char_length("actionKey") > 0
        AND char_length("expectedFingerprint") > 0
        AND char_length("dedupeKey") > 0
        AND char_length("argsHash") > 0
        AND char_length("reasoning") BETWEEN 1 AND 1000
      ),
    CONSTRAINT "McpInboxProposal_actor_check"
      CHECK (
        "actorChannel" = 'mcp'
        AND char_length("actorClientId") > 0
        AND char_length("actorGrantId") > 0
      ),
    CONSTRAINT "McpInboxProposal_completion_check"
      CHECK (
        (
          "status" = 'Proposed'
          AND "commandId" IS NULL
          AND "resultCode" IS NULL
          AND "completedAt" IS NULL
          AND "supersededAt" IS NULL
          AND "decidedByUserId" IS NULL
          AND "decidedByClientId" IS NULL
          AND "decidedByGrantId" IS NULL
        )
        OR
        (
          "status" = 'Completed'
          AND "commandId" IS NOT NULL
          AND "resultCode" IS NOT NULL
          AND "completedAt" IS NOT NULL
          AND "supersededAt" IS NULL
          AND "decidedByUserId" IS NOT NULL
          AND "decidedByClientId" IS NOT NULL
          AND "decidedByGrantId" IS NOT NULL
        )
        OR
        (
          "status" = 'Superseded'
          AND "commandId" IS NULL
          AND "resultCode" IS NULL
          AND "completedAt" IS NULL
          AND "supersededAt" IS NOT NULL
          AND "decidedByUserId" IS NULL
          AND "decidedByClientId" IS NULL
          AND "decidedByGrantId" IS NULL
        )
      )
);

CREATE UNIQUE INDEX "McpInboxProposal_orgId_id_key"
  ON "McpInboxProposal"("orgId", "id");
CREATE INDEX "McpInboxProposal_orgId_status_createdAt_idx"
  ON "McpInboxProposal"("orgId", "status", "createdAt");
CREATE INDEX "McpInboxProposal_orgId_itemId_status_idx"
  ON "McpInboxProposal"("orgId", "itemId", "status");

-- Exactly one open connector intent may attach to one open Inbox item. A second
-- action with different prose/arguments must be an explicit conflict, not a
-- second card-shaped thing the owner has to clear.
CREATE UNIQUE INDEX "McpInboxProposal_open_item_unique"
  ON "McpInboxProposal"("orgId", "itemId")
  WHERE "status" = 'Proposed';

-- Retry identity is separately pinned so a lost MCP response returns the same
-- proposal even if a future caller reaches it by its canonical key first.
CREATE UNIQUE INDEX "McpInboxProposal_open_dedupe_unique"
  ON "McpInboxProposal"("orgId", "dedupeKey")
  WHERE "status" = 'Proposed';

ALTER TABLE "McpInboxProposal"
  ADD CONSTRAINT "McpInboxProposal_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "McpInboxProposal"
  ADD CONSTRAINT "McpInboxProposal_orgId_itemId_fkey"
  FOREIGN KEY ("orgId", "itemId") REFERENCES "InboxItem"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "McpInboxProposal"
  ADD CONSTRAINT "McpInboxProposal_orgId_commandId_fkey"
  FOREIGN KEY ("orgId", "commandId") REFERENCES "InboxCommand"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."McpInboxProposal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."McpInboxProposal" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."McpInboxProposal"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
