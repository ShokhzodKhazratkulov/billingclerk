-- Official Gmail OAuth/Pub-Sub -> reconciliation-agent delivery ledger.
-- Provider identifiers and bounded outcomes only: no email body is mirrored here.

CREATE TABLE "GmailReconIngestion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "gmailConnectionId" TEXT NOT NULL,
    "gmailMessageId" TEXT NOT NULL,
    "gmailThreadId" TEXT NOT NULL,
    "gmailHistoryId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Processing',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "lastErrorCode" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailReconIngestion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GmailReconIngestion_status_check"
      CHECK ("status" IN ('Processing', 'Processed', 'Skipped', 'Review', 'Failed')),
    CONSTRAINT "GmailReconIngestion_attempts_check"
      CHECK ("attempts" >= 1 AND "attempts" <= 100),
    CONSTRAINT "GmailReconIngestion_history_id_check"
      CHECK ("gmailHistoryId" ~ '^[1-9][0-9]*$'),
    CONSTRAINT "GmailReconIngestion_message_id_size_check"
      CHECK (char_length("gmailMessageId") BETWEEN 1 AND 200),
    CONSTRAINT "GmailReconIngestion_thread_id_size_check"
      CHECK (char_length("gmailThreadId") BETWEEN 1 AND 200),
    CONSTRAINT "GmailReconIngestion_error_code_size_check"
      CHECK ("lastErrorCode" IS NULL OR char_length("lastErrorCode") <= 80),
    CONSTRAINT "GmailReconIngestion_terminal_shape_check"
      CHECK (
        ("status" IN ('Processed', 'Skipped', 'Review') AND "processedAt" IS NOT NULL)
        OR ("status" IN ('Processing', 'Failed') AND "processedAt" IS NULL)
      )
);

CREATE UNIQUE INDEX "GmailReconIngestion_connection_message_key"
  ON "GmailReconIngestion"("gmailConnectionId", "gmailMessageId");
CREATE INDEX "GmailReconIngestion_org_status_updated_idx"
  ON "GmailReconIngestion"("orgId", "status", "updatedAt");
CREATE INDEX "GmailReconIngestion_org_thread_idx"
  ON "GmailReconIngestion"("orgId", "gmailThreadId");

ALTER TABLE "GmailReconIngestion"
  ADD CONSTRAINT "GmailReconIngestion_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GmailReconIngestion"
  ADD CONSTRAINT "GmailReconIngestion_org_connection_fkey"
  FOREIGN KEY ("orgId", "gmailConnectionId")
  REFERENCES "GmailConnection"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."GmailReconIngestion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailReconIngestion" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailReconIngestion"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
