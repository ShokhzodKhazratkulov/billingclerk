-- D1 — Document substrate (tenant table + IngestionLog pointer).
--   (a) Document — one row per ORIGINAL ingested file (rate-con/BOL/dispatch
--       sheet) persisted to R2, plus the Gemini extraction snapshot at ingest.
--       Consolidates the audit trail both load-creation paths (telegram bot, web
--       upload) previously recorded only ad-hoc via Load.sourceDocumentKey.
--   (b) IngestionLog.documentId — the Document this log entry describes, when one
--       was persisted. Additive + NULLABLE (every existing row backfills NULL:
--       those predate the substrate). Plain pointer, NOT a relation FK.
--   (c) FULL RLS on the new tenant table (rls-coverage.test.ts enforces it).

-- AlterTable: IngestionLog.documentId — loose nullable pointer (write-once trace,
-- so a later-pruned Document must not dangle a constraint). NO RLS block:
-- IngestionLog already carries tenant_isolation; a nullable column adds no gap.
ALTER TABLE "IngestionLog" ADD COLUMN "documentId" TEXT;

-- CreateTable: Document — the ingested-file ledger.
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mime" TEXT,
    "sizeBytes" INTEGER,
    "filename" TEXT,
    "source" TEXT NOT NULL,
    "loadId" TEXT,
    "parsedData" JSONB,
    "parsedGrossCents" INTEGER,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Document_orgId_loadId_idx" ON "Document"("orgId", "loadId");
CREATE INDEX "Document_orgId_sha256_idx" ON "Document"("orgId", "sha256");
CREATE INDEX "Document_orgId_createdAt_idx" ON "Document"("orgId", "createdAt");

-- AddForeignKey (org: Cascade — a document dies with its tenant; load: SetNull —
-- a document OUTLIVES its load's deletion as an honest orphan record of what was
-- ingested, so deleting a load must not cascade away the audit trail).
ALTER TABLE "Document" ADD CONSTRAINT "Document_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Document" ADD CONSTRAINT "Document_loadId_fkey" FOREIGN KEY ("loadId") REFERENCES "Load"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RLS on the new tenant table — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage.test.ts asserts FORCE + policy for every orgId table; rls-behavior
-- proves filtering via rls_app; clone of migration 20260710090000_ar_reply_substrate).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- DunningEvent/BrokerReply/ArFollowUp), and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."Document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Document" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Document"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
