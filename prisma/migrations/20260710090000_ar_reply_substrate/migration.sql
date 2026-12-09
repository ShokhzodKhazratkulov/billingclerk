-- Dunning Reply Agent — data substrate (R1, SUBSTRATE ONLY, no LLM).
--   (a) DunningEvent.messageId — the Resend outbound message id (threading anchor
--       for inbound In-Reply-To reply matching). Additive + NULLABLE.
--   (b) BrokerReply — one row per INBOUND broker reply, correlated back to the
--       outbound touch; @@unique(orgId, providerMessageId) for replay-drop.
--   (c) ArFollowUp — a broker-driven pause on the ladder (promise / dispute-hold).
--       R3 wires it into the escalation scan; R1 only creates the table.
--   (d) FULL RLS on both new tenant tables (rls-coverage.test.ts enforces it).

-- AlterTable: DunningEvent.messageId — the provider (Resend) outbound message id,
-- captured on the trusted-path send. Additive + NULLABLE, so every existing row
-- backfills as NULL (= no threading anchor, historically correct: those sends
-- predate the reply substrate, or were skips/bounces with no message). NO RLS
-- block: DunningEvent already carries the tenant_isolation policy from the
-- ar-agent substrate migration; a nullable column adds no coverage gap.
ALTER TABLE "DunningEvent" ADD COLUMN "messageId" TEXT;

-- CreateTable: BrokerReply — inbound broker reply ledger (idempotent ingest).
CREATE TABLE "BrokerReply" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "customerId" TEXT,
    "dunningEventId" TEXT,
    "sendId" TEXT,
    "fromEmail" TEXT NOT NULL,
    "subject" TEXT,
    "rawText" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "agentActionId" TEXT,
    "parsedKind" TEXT,
    "parsedConfidence" DOUBLE PRECISION,
    "parsedPromisedDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrokerReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- Replay-drop: one row per inbound provider message per org. Both key fields are
-- NON-NULLABLE, so a plain UNIQUE is safe — no PG NULL-distinctness trap (C-1);
-- the idempotency claim (create → on P2002 no-op) relies on this uniqueness.
CREATE UNIQUE INDEX "BrokerReply_orgId_providerMessageId_key" ON "BrokerReply"("orgId", "providerMessageId");
CREATE INDEX "BrokerReply_orgId_idx" ON "BrokerReply"("orgId");
CREATE INDEX "BrokerReply_orgId_customerId_idx" ON "BrokerReply"("orgId", "customerId");

-- CreateTable: ArFollowUp — broker-driven ladder pause (promise / dispute-hold).
CREATE TABLE "ArFollowUp" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "pausedUntil" TIMESTAMP(3) NOT NULL,
    "promisedDate" TIMESTAMP(3),
    "sourceReplyId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,

    CONSTRAINT "ArFollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ArFollowUp_orgId_idx" ON "ArFollowUp"("orgId");
CREATE INDEX "ArFollowUp_orgId_customerId_status_idx" ON "ArFollowUp"("orgId", "customerId", "status");

-- AddForeignKey (org only — mirrors AgentAction/ArSnapshot: the loose customerId /
-- dunningEventId / sourceReplyId are intentionally NOT FKs, so an unmatched reply
-- or a follow-up whose reply is later pruned never dangles a constraint).
ALTER TABLE "BrokerReply" ADD CONSTRAINT "BrokerReply_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArFollowUp" ADD CONSTRAINT "ArFollowUp_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on the two new tenant tables — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage.test.ts asserts FORCE + policy for every orgId table; rls-behavior
-- proves filtering via rls_app; clone of migration 20260709070000_ar_agent_substrate).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- DunningEvent/AgentAction/ArSnapshot), and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."BrokerReply" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."BrokerReply" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."BrokerReply"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."ArFollowUp" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ArFollowUp" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ArFollowUp"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
