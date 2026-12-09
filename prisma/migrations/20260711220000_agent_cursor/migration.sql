-- AgentCursor — a tiny tenant-scoped key/value cursor store for agent pollers.
--   The Gmail evidence poller (src/lib/recon-agent/gmail-poll.ts) persists the last
--   fully-processed IMAP UID here (key "gmail-evidence-uid") so each cron run fetches
--   only mail newer than the last good message. Generic (orgId, key)→value so a future
--   poller (another mailbox, an API stream) reuses the same table without a migration.
--   value is TEXT (the caller serializes — a UID is a decimal string). FULL RLS on the
--   new tenant table (rls-coverage.test.ts enforces).

-- CreateTable
CREATE TABLE "AgentCursor" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentCursor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: ONE cursor per (orgId, key) — the upsert target. Both columns are
-- NOT NULL so the unique has no NULL-leak; it doubles as the read index.
CREATE UNIQUE INDEX "AgentCursor_orgId_key_key" ON "AgentCursor"("orgId", "key");

-- AddForeignKey (org: Cascade — a cursor dies with its tenant).
ALTER TABLE "AgentCursor" ADD CONSTRAINT "AgentCursor_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on the new tenant table — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage.test.ts asserts FORCE + policy for every orgId table; rls-behavior
-- proves filtering via rls_app; clone of migration 20260711200000_payment_evidence).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- PaymentEvidence/Document/BrokerReply/ArFollowUp), and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."AgentCursor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AgentCursor" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."AgentCursor"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
