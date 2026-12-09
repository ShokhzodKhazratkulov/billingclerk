-- REC-1 — PaymentEvidence substrate (reconciliation agent evidence base).
--   ONE row per parsed remittance line: a payer's payment claim, extracted from a
--   pasted remittance doc by a deterministic per-payer adapter (or the Gemini
--   fallback). This is the read-only evidence base the three-signal matcher reasons
--   over; REC-1 writes NO money — a matched row becomes an AgentAction card that
--   REC-2 executes. FULL RLS on the new tenant table (rls-coverage.test.ts enforces).

-- CreateTable: PaymentEvidence — the parsed-remittance ledger.
--   amountCents is NULLABLE (NULL = evidence named NO amount — NEVER 0, C-5).
--   customerId / sourceDocumentId / sourceBrokerReplyId / matchedFinancialsId are
--   LOOSE pointers (one inbox spine spans many entity kinds), intentionally NOT FKs
--   — same stance as AgentAction/ArFollowUp — so a pruned load/doc/reply never
--   dangles a constraint on an evidence row.
CREATE TABLE "PaymentEvidence" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "customerId" TEXT,
    "payerLabel" TEXT NOT NULL,
    "claimedRef" TEXT NOT NULL,
    "normalizedRef" TEXT NOT NULL,
    "amountCents" INTEGER,
    "evidenceDate" TIMESTAMP(3),
    "method" TEXT NOT NULL,
    "sourceDocumentId" TEXT,
    "sourceBrokerReplyId" TEXT,
    "rawExtract" JSONB,
    "parsedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "matchedFinancialsId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
--   (orgId, status)        — the worklist read (unmatched/held) for the cron re-sweep.
--   (orgId, normalizedRef) — the matcher's candidate lookup + intake dedupe pre-check.
--   (orgId, createdAt)     — recency listing for the future paste tab (REC-2).
CREATE INDEX "PaymentEvidence_orgId_status_idx" ON "PaymentEvidence"("orgId", "status");
CREATE INDEX "PaymentEvidence_orgId_normalizedRef_idx" ON "PaymentEvidence"("orgId", "normalizedRef");
CREATE INDEX "PaymentEvidence_orgId_createdAt_idx" ON "PaymentEvidence"("orgId", "createdAt");

-- AddForeignKey (org: Cascade — evidence dies with its tenant). The customerId and
-- the other pointers are deliberately NOT FKs (loose (type,id) pairs — see above).
ALTER TABLE "PaymentEvidence" ADD CONSTRAINT "PaymentEvidence_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on the new tenant table — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage.test.ts asserts FORCE + policy for every orgId table; rls-behavior
-- proves filtering via rls_app; clone of migration 20260710190000_document_substrate).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- Document/BrokerReply/ArFollowUp), and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."PaymentEvidence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PaymentEvidence" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PaymentEvidence"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
