-- Durable, tenant-scoped progress for conservative recovery after Gmail has
-- expired a mailbox history cursor. The current INBOX is exhaustively scanned;
-- the completed row stays in Review because Gmail cannot reconstruct messages
-- deleted or removed from INBOX during the unavailable history window.

CREATE TABLE "GmailHistoryRecovery" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "sourceHistoryId" TEXT,
  "targetHistoryId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'Processing',
  "pageToken" TEXT,
  "nextPageToken" TEXT,
  "pageMessageRefs" TEXT,
  "pagesProcessed" INTEGER NOT NULL DEFAULT 0,
  "messagesDiscovered" INTEGER NOT NULL DEFAULT 0,
  "pageTokenRestarts" INTEGER NOT NULL DEFAULT 0,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "lastErrorCode" TEXT,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "GmailHistoryRecovery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailHistoryRecovery_source_history_check"
    CHECK ("sourceHistoryId" IS NULL OR "sourceHistoryId" ~ '^[1-9][0-9]*$'),
  CONSTRAINT "GmailHistoryRecovery_target_history_check"
    CHECK ("targetHistoryId" ~ '^[1-9][0-9]*$'),
  CONSTRAINT "GmailHistoryRecovery_status_check"
    CHECK ("status" IN ('Processing', 'Review')),
  CONSTRAINT "GmailHistoryRecovery_progress_check"
    CHECK (
      "pagesProcessed" >= 0
      AND "messagesDiscovered" >= 0
      AND "pageTokenRestarts" BETWEEN 0 AND 1
      AND "revision" >= 1
    ),
  CONSTRAINT "GmailHistoryRecovery_page_token_size_check"
    CHECK (
      ("pageToken" IS NULL OR octet_length("pageToken") BETWEEN 1 AND 1000)
      AND ("nextPageToken" IS NULL OR octet_length("nextPageToken") BETWEEN 1 AND 1000)
    ),
  CONSTRAINT "GmailHistoryRecovery_page_refs_size_check"
    CHECK (
      "pageMessageRefs" IS NULL
      OR octet_length("pageMessageRefs") BETWEEN 2 AND 100000
    ),
  CONSTRAINT "GmailHistoryRecovery_error_code_size_check"
    CHECK ("lastErrorCode" IS NULL OR octet_length("lastErrorCode") <= 80),
  CONSTRAINT "GmailHistoryRecovery_status_shape_check"
    CHECK (
      (
        "status" = 'Processing'
        AND "completedAt" IS NULL
      )
      OR (
        "status" = 'Review'
        AND "completedAt" IS NOT NULL
        AND "pageToken" IS NULL
        AND "nextPageToken" IS NULL
        AND "pageMessageRefs" IS NULL
        AND "lastErrorCode" IS NOT NULL
        AND "lastErrorCode" = 'gmail_history_gap_unverifiable'
      )
    )
);

CREATE UNIQUE INDEX "GmailHistoryRecovery_connection_target_key"
  ON "GmailHistoryRecovery"("gmailConnectionId", "targetHistoryId");
CREATE UNIQUE INDEX "GmailHistoryRecovery_one_processing_per_connection_key"
  ON "GmailHistoryRecovery"("gmailConnectionId")
  WHERE "status" = 'Processing';
CREATE INDEX "GmailHistoryRecovery_org_status_updated_idx"
  ON "GmailHistoryRecovery"("orgId", "status", "updatedAt");

ALTER TABLE "GmailHistoryRecovery"
  ADD CONSTRAINT "GmailHistoryRecovery_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailHistoryRecovery_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES "GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."GmailHistoryRecovery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailHistoryRecovery" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailHistoryRecovery"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
