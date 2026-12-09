-- Tenant-safe Gmail inbox settings, explicit access grants, local view receipts,
-- and an outbound-send idempotency ledger.
--
-- This migration is additive. Existing Gmail mailboxes retain today's behavior
-- through accessMode="Everyone"; later settings changes use settingsVersion CAS.

ALTER TABLE "GmailConnection"
  ADD COLUMN "accessMode" TEXT NOT NULL DEFAULT 'Everyone',
  ADD COLUMN "signatureHtml" TEXT,
  ADD COLUMN "signatureText" TEXT,
  ADD COLUMN "signatureEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "settingsVersion" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "GmailConnection"
  ADD CONSTRAINT "GmailConnection_accessMode_check"
    CHECK ("accessMode" IN ('Everyone', 'Roles', 'Users', 'Private')),
  ADD CONSTRAINT "GmailConnection_settingsVersion_check"
    CHECK ("settingsVersion" >= 1),
  ADD CONSTRAINT "GmailConnection_signatureHtml_size_check"
    CHECK ("signatureHtml" IS NULL OR octet_length("signatureHtml") <= 20000),
  ADD CONSTRAINT "GmailConnection_signatureText_size_check"
    CHECK ("signatureText" IS NULL OR octet_length("signatureText") <= 5000),
  ADD CONSTRAINT "GmailConnection_signature_enabled_shape_check"
    CHECK (
      "signatureEnabled" = false
      OR (
        "signatureHtml" IS NOT NULL
        AND "signatureText" IS NOT NULL
        AND length(btrim("signatureText")) > 0
      )
    );

CREATE TABLE "GmailInboxGrant" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "role" TEXT,
  "userId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "GmailInboxGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailInboxGrant_subject_check" CHECK (
    ("role" IS NOT NULL AND "userId" IS NULL)
    OR ("role" IS NULL AND "userId" IS NOT NULL)
  ),
  CONSTRAINT "GmailInboxGrant_role_check" CHECK (
    "role" IS NULL
    OR "role" IN ('owner', 'admin', 'dispatcher', 'accountant', 'driver', 'readonly')
  )
);

CREATE TABLE "GmailMessageReadReceipt" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "gmailThreadId" TEXT NOT NULL,
  "gmailMessageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "GmailMessageReadReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailReadReceipt_resource_size_check" CHECK (
    octet_length("gmailThreadId") BETWEEN 1 AND 200
    AND octet_length("gmailMessageId") BETWEEN 1 AND 200
  )
);

CREATE TABLE "GmailSendAttempt" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'Processing',
  "gmailMessageId" TEXT,
  "gmailThreadId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "GmailSendAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailSendAttempt_request_size_check"
    CHECK (octet_length("requestId") BETWEEN 1 AND 200),
  CONSTRAINT "GmailSendAttempt_payload_hash_check"
    CHECK ("payloadHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "GmailSendAttempt_mode_check"
    CHECK ("mode" IN ('New', 'Reply', 'ReplyAll', 'Forward')),
  CONSTRAINT "GmailSendAttempt_status_check"
    CHECK ("status" IN ('Processing', 'Sent', 'Unknown', 'Failed')),
  CONSTRAINT "GmailSendAttempt_sent_shape_check" CHECK (
    "status" <> 'Sent'
    OR ("gmailMessageId" IS NOT NULL AND "gmailThreadId" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "GmailInboxGrant_connection_role_key"
  ON "GmailInboxGrant"("gmailConnectionId", "role");
CREATE UNIQUE INDEX "GmailInboxGrant_connection_user_key"
  ON "GmailInboxGrant"("gmailConnectionId", "userId");
CREATE INDEX "GmailInboxGrant_org_connection_idx"
  ON "GmailInboxGrant"("orgId", "gmailConnectionId");

CREATE UNIQUE INDEX "GmailReadReceipt_message_user_key"
  ON "GmailMessageReadReceipt"("gmailConnectionId", "gmailMessageId", "userId");
CREATE INDEX "GmailReadReceipt_org_thread_read_idx"
  ON "GmailMessageReadReceipt"("orgId", "gmailThreadId", "readAt");

CREATE UNIQUE INDEX "GmailSendAttempt_connection_user_request_key"
  ON "GmailSendAttempt"("gmailConnectionId", "userId", "requestId");
CREATE INDEX "GmailSendAttempt_org_status_updated_idx"
  ON "GmailSendAttempt"("orgId", "status", "updatedAt");

ALTER TABLE "GmailInboxGrant"
  ADD CONSTRAINT "GmailInboxGrant_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailInboxGrant_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES "GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailInboxGrant_user_org_fkey"
    FOREIGN KEY ("userId", "orgId")
    REFERENCES "UserOrganization"("userId", "orgId")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GmailMessageReadReceipt"
  ADD CONSTRAINT "GmailMessageReadReceipt_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailReadReceipt_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES "GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailReadReceipt_user_org_fkey"
    FOREIGN KEY ("userId", "orgId")
    REFERENCES "UserOrganization"("userId", "orgId")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GmailSendAttempt"
  ADD CONSTRAINT "GmailSendAttempt_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "GmailSendAttempt_org_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES "GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Every new tenant table is deny-by-default under rls_app.
ALTER TABLE public."GmailInboxGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailInboxGrant" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailInboxGrant"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."GmailMessageReadReceipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailMessageReadReceipt" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailMessageReadReceipt"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."GmailSendAttempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailSendAttempt" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailSendAttempt"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
