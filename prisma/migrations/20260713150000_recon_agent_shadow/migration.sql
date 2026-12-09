-- REC-3 — ReconAgentShadow substrate (A/B shadow log).
--   ONE row per email scored BOTH ways: the CURRENT regex/adapter pipeline's live outcome
--   vs the REASONING agent's (reason.ts) shadow decision. NO cards, NO money — a read-only,
--   diffable ledger the owner reviews to confirm the agent zeroes the phantoms + matches the
--   real remittances BEFORE cutover. Recon-derived + disposable. FULL RLS on the tenant table
--   (rls-coverage.test.ts enforces). documentId is a LOOSE pointer (the archived .eml), not an FK.

CREATE TABLE "ReconAgentShadow" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT,
    "subject" TEXT,
    "from" TEXT,
    "liveOutcome" TEXT,
    "liveRef" TEXT,
    "reasonIsRemittance" BOOLEAN NOT NULL,
    "reasonFinancialsId" TEXT,
    "reasonRef" TEXT,
    "reasonPayer" TEXT,
    "reasonConfidence" DOUBLE PRECISION NOT NULL,
    "reasonReasoning" TEXT,
    "agree" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconAgentShadow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
--   (orgId, createdAt) — recency listing of a shadow run.
--   (orgId, agree)     — the diff headline: agree=false rows are where agent≠pipeline.
CREATE INDEX "ReconAgentShadow_orgId_createdAt_idx" ON "ReconAgentShadow"("orgId", "createdAt");
CREATE INDEX "ReconAgentShadow_orgId_agree_idx" ON "ReconAgentShadow"("orgId", "agree");

-- AddForeignKey (org: Cascade — shadow rows die with the tenant). documentId is deliberately
-- NOT an FK (a loose pointer to the archived .eml — a pruned Document never dangles a constraint).
ALTER TABLE "ReconAgentShadow" ADD CONSTRAINT "ReconAgentShadow_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on the new tenant table — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage.test.ts asserts FORCE + policy for every orgId table; clone of the
-- PaymentEvidence/Document migrations). No explicit GRANT to rls_app: ALTER DEFAULT
-- PRIVILEGES already grants rls_app DML on new owner-created tables (verified live on Neon),
-- and an explicit GRANT would break `prisma migrate dev`'s shadow DB (no rls_app role there).
ALTER TABLE public."ReconAgentShadow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ReconAgentShadow" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ReconAgentShadow"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
