-- Per-load, opt-in Gmail customer updates with a durable outbox/history.
-- Incoming Gmail remains Pub/Sub driven; this table supports the separate,
-- time-based customer-update scheduler.

CREATE TABLE "GmailCustomerUpdatePolicy" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "toAddresses" TEXT[] NOT NULL,
  "ccAddresses" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "intervalMinutes" INTEGER NOT NULL DEFAULT 120,
  "inTransitOnly" BOOLEAN NOT NULL DEFAULT true,
  "suppressWhenDelayed" BOOLEAN NOT NULL DEFAULT true,
  "includeLatestGps" BOOLEAN NOT NULL DEFAULT true,
  "attachRateConfirmations" BOOLEAN NOT NULL DEFAULT false,
  "nextRunAt" TIMESTAMP(3),
  "attentionCode" TEXT,
  "attentionAt" TIMESTAMP(3),
  "settingsVersion" INTEGER NOT NULL DEFAULT 1,
  "authorizedByUserId" TEXT NOT NULL,
  "authorizedByEmail" TEXT NOT NULL,
  "authorizedByRole" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "GmailCustomerUpdatePolicy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailUpdatePolicy_interval_check"
    CHECK ("intervalMinutes" IN (60, 120, 240, 360)),
  CONSTRAINT "GmailUpdatePolicy_recipients_check"
    CHECK (
      cardinality("toAddresses") BETWEEN 1 AND 25
      AND cardinality("ccAddresses") BETWEEN 0 AND 25
      AND cardinality("toAddresses") + cardinality("ccAddresses") <= 25
    ),
  CONSTRAINT "GmailUpdatePolicy_enabled_shape_check"
    CHECK ("enabled" = false OR "nextRunAt" IS NOT NULL),
  CONSTRAINT "GmailUpdatePolicy_settings_version_check"
    CHECK ("settingsVersion" >= 1),
  CONSTRAINT "GmailUpdatePolicy_attention_size_check"
    CHECK ("attentionCode" IS NULL OR octet_length("attentionCode") BETWEEN 1 AND 100),
  CONSTRAINT "GmailUpdatePolicy_actor_size_check"
    CHECK (
      octet_length("authorizedByUserId") BETWEEN 1 AND 200
      AND octet_length("authorizedByEmail") BETWEEN 3 AND 320
      AND octet_length("authorizedByRole") BETWEEN 1 AND 40
    )
);

CREATE TABLE "GmailCustomerUpdateDelivery" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "policyId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "policySettingsVersion" INTEGER NOT NULL,
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "toAddresses" TEXT[] NOT NULL,
  "ccAddresses" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "sourceCheckinId" TEXT,
  "sourceCheckinAt" TIMESTAMP(3),
  "attachmentManifest" JSONB NOT NULL,
  "payloadHash" TEXT,
  "status" TEXT NOT NULL DEFAULT 'Pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3),
  "leaseExpiresAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "gmailMessageId" TEXT,
  "gmailThreadId" TEXT,
  "sentAt" TIMESTAMP(3),
  "resolution" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "resolvedByUserId" TEXT,
  "retryOfDeliveryId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "GmailCustomerUpdateDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailUpdateDelivery_status_check"
    CHECK ("status" IN (
      'Pending', 'Processing', 'Sent', 'Failed', 'Unknown',
      'AcknowledgedSent', 'Cancelled'
    )),
  CONSTRAINT "GmailUpdateDelivery_resolution_check"
    CHECK ("resolution" IS NULL OR "resolution" IN ('AcknowledgedSent', 'RetryAuthorized')),
  CONSTRAINT "GmailUpdateDelivery_attempts_check"
    CHECK ("attempts" BETWEEN 0 AND 100),
  CONSTRAINT "GmailUpdateDelivery_settings_version_check"
    CHECK ("policySettingsVersion" >= 1),
  CONSTRAINT "GmailUpdateDelivery_recipients_check"
    CHECK (
      cardinality("toAddresses") BETWEEN 1 AND 25
      AND cardinality("ccAddresses") BETWEEN 0 AND 25
      AND cardinality("toAddresses") + cardinality("ccAddresses") <= 25
    ),
  CONSTRAINT "GmailUpdateDelivery_content_size_check"
    CHECK (
      octet_length("subject") BETWEEN 1 AND 998
      AND octet_length("body") BETWEEN 1 AND 100000
      AND octet_length("attachmentManifest"::TEXT) <= 20000
    ),
  CONSTRAINT "GmailUpdateDelivery_payload_hash_check"
    CHECK ("payloadHash" IS NULL OR "payloadHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "GmailUpdateDelivery_error_size_check"
    CHECK ("lastErrorCode" IS NULL OR octet_length("lastErrorCode") BETWEEN 1 AND 100),
  CONSTRAINT "GmailUpdateDelivery_processing_shape_check"
    CHECK ("status" <> 'Processing' OR "leaseExpiresAt" IS NOT NULL),
  CONSTRAINT "GmailUpdateDelivery_sent_shape_check"
    CHECK (
      "status" <> 'Sent'
      OR (
        "gmailMessageId" IS NOT NULL
        AND "gmailThreadId" IS NOT NULL
        AND "sentAt" IS NOT NULL
      )
    ),
  CONSTRAINT "GmailUpdateDelivery_resolution_shape_check"
    CHECK (
      ("resolution" IS NULL AND "resolvedAt" IS NULL AND "resolvedByUserId" IS NULL)
      OR (
        "resolution" IS NOT NULL
        AND "resolvedAt" IS NOT NULL
        AND "resolvedByUserId" IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX "GmailUpdatePolicy_org_id_key"
  ON "GmailCustomerUpdatePolicy"("orgId", "id");
CREATE UNIQUE INDEX "GmailUpdatePolicy_org_load_key"
  ON "GmailCustomerUpdatePolicy"("orgId", "loadId");
CREATE INDEX "GmailUpdatePolicy_org_due_idx"
  ON "GmailCustomerUpdatePolicy"("orgId", "enabled", "nextRunAt");
CREATE INDEX "GmailUpdatePolicy_org_connection_idx"
  ON "GmailCustomerUpdatePolicy"("orgId", "gmailConnectionId");

CREATE UNIQUE INDEX "GmailUpdateDelivery_org_id_key"
  ON "GmailCustomerUpdateDelivery"("orgId", "id");
CREATE UNIQUE INDEX "GmailUpdateDelivery_retry_of_key"
  ON "GmailCustomerUpdateDelivery"("orgId", "retryOfDeliveryId");
CREATE UNIQUE INDEX "GmailUpdateDelivery_policy_schedule_key"
  ON "GmailCustomerUpdateDelivery"("policyId", "scheduledFor");
CREATE INDEX "GmailUpdateDelivery_org_retry_idx"
  ON "GmailCustomerUpdateDelivery"("orgId", "status", "nextAttemptAt");
CREATE INDEX "GmailUpdateDelivery_org_policy_created_idx"
  ON "GmailCustomerUpdateDelivery"("orgId", "policyId", "createdAt");

ALTER TABLE "GmailCustomerUpdatePolicy"
  ADD CONSTRAINT "GmailUpdatePolicy_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailUpdatePolicy_org_load_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES "Load"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailUpdatePolicy_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES "GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GmailCustomerUpdateDelivery"
  ADD CONSTRAINT "GmailUpdateDelivery_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailUpdateDelivery_org_policy_fkey"
    FOREIGN KEY ("orgId", "policyId")
    REFERENCES "GmailCustomerUpdatePolicy"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailUpdateDelivery_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES "GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailUpdateDelivery_org_retry_of_fkey"
    FOREIGN KEY ("orgId", "retryOfDeliveryId")
    REFERENCES "GmailCustomerUpdateDelivery"("orgId", "id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE public."GmailCustomerUpdatePolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailCustomerUpdatePolicy" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailCustomerUpdatePolicy"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."GmailCustomerUpdateDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailCustomerUpdateDelivery" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailCustomerUpdateDelivery"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
