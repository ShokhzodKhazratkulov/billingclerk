-- Multi-tenant Gmail workspace substrate.
--
-- GmailConnection is the org-scoped OAuth grant. Tokens are encrypted in the
-- application before insert; the DB sees only AES-256-GCM envelopes.
-- GmailClassification is the idempotent/auditable AI-label result. Message bodies
-- remain in Gmail and are not mirrored into Postgres by this phase.

CREATE TABLE "GmailConnection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "googleAccountId" TEXT NOT NULL,
    "emailAddress" TEXT NOT NULL,
    "accessTokenEnc" TEXT,
    "refreshTokenEnc" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "tokenVersion" INTEGER NOT NULL DEFAULT 1,
    "scopes" TEXT NOT NULL,
    "connectedByUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Connecting',
    "historyId" TEXT,
    "watchExpiresAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GmailClassification" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "gmailConnectionId" TEXT NOT NULL,
    "gmailMessageId" TEXT NOT NULL,
    "gmailThreadId" TEXT NOT NULL,
    "classifierVersion" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "reasoning" TEXT NOT NULL,
    "gmailLabelId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'Processing',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" TEXT,
    "classifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailClassification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GmailConnection_googleAccountId_key"
  ON "GmailConnection"("googleAccountId")
  WHERE "status" <> 'Revoked';
CREATE UNIQUE INDEX "GmailConnection_orgId_emailAddress_key"
  ON "GmailConnection"("orgId", "emailAddress")
  WHERE "status" <> 'Revoked';
CREATE UNIQUE INDEX "GmailConnection_orgId_id_key"
  ON "GmailConnection"("orgId", "id");
CREATE INDEX "GmailConnection_orgId_googleAccountId_idx"
  ON "GmailConnection"("orgId", "googleAccountId");
CREATE INDEX "GmailConnection_orgId_emailAddress_idx"
  ON "GmailConnection"("orgId", "emailAddress");
CREATE INDEX "GmailConnection_orgId_status_idx"
  ON "GmailConnection"("orgId", "status");

CREATE UNIQUE INDEX "GmailClassification_gmailConnectionId_gmailMessageId_classifierVersion_key"
  ON "GmailClassification"("gmailConnectionId", "gmailMessageId", "classifierVersion");
CREATE INDEX "GmailClassification_orgId_status_updatedAt_idx"
  ON "GmailClassification"("orgId", "status", "updatedAt");
CREATE INDEX "GmailClassification_orgId_gmailThreadId_idx"
  ON "GmailClassification"("orgId", "gmailThreadId");

ALTER TABLE "GmailConnection"
  ADD CONSTRAINT "GmailConnection_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GmailClassification"
  ADD CONSTRAINT "GmailClassification_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GmailClassification"
  ADD CONSTRAINT "GmailClassification_orgId_gmailConnectionId_fkey"
  FOREIGN KEY ("orgId", "gmailConnectionId")
  REFERENCES "GmailConnection"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Every tenant table is deny-by-default under rls_app. The callback already knows
-- the signed orgId, so neither table is a bootstrap exemption.
ALTER TABLE public."GmailConnection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailConnection" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailConnection"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."GmailClassification" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailClassification" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailClassification"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
