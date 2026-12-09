-- Phase 6 native operations: explicit availability, durable dispatch messaging,
-- registered devices, consent-bound location sessions, and structured
-- exceptions. All tenant tables carry the full RLS trio.

ALTER TABLE "Driver"
  ADD COLUMN "availabilityStatus" TEXT NOT NULL DEFAULT 'Available',
  ADD COLUMN "availabilityNote" TEXT,
  ADD COLUMN "availabilityUpdatedAt" TIMESTAMP(3);

CREATE TABLE "OperationsConversation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "loadId" TEXT,
    "driverId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "lastMessageAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OperationsConversation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OperationsMessage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "authorDriverId" TEXT,
    "authorRole" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "clientMutationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OperationsMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MobileDevice" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "driverId" TEXT,
    "installationId" TEXT NOT NULL,
    "expoPushToken" TEXT,
    "platform" TEXT NOT NULL DEFAULT 'ios',
    "status" TEXT NOT NULL DEFAULT 'Active',
    "appVersion" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MobileDevice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DriverLocationShare" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "consentUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMP(3),
    "lastCheckinAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DriverLocationShare_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LoadException" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "driverId" TEXT,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'Medium',
    "summary" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Open',
    "clientMutationId" TEXT,
    "reportedByUserId" TEXT NOT NULL,
    "acknowledgedByUserId" TEXT,
    "resolvedByUserId" TEXT,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LoadException_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OperationsConversation_orgId_scopeKey_key"
  ON "OperationsConversation"("orgId", "scopeKey");
CREATE UNIQUE INDEX "OperationsConversation_orgId_id_key"
  ON "OperationsConversation"("orgId", "id");
CREATE INDEX "OperationsConversation_orgId_driverId_lastMessageAt_idx"
  ON "OperationsConversation"("orgId", "driverId", "lastMessageAt");
CREATE INDEX "OperationsConversation_orgId_loadId_lastMessageAt_idx"
  ON "OperationsConversation"("orgId", "loadId", "lastMessageAt");

CREATE UNIQUE INDEX "OperationsMessage_orgId_clientMutationId_key"
  ON "OperationsMessage"("orgId", "clientMutationId")
  WHERE "clientMutationId" IS NOT NULL;
CREATE INDEX "OperationsMessage_orgId_conversationId_createdAt_idx"
  ON "OperationsMessage"("orgId", "conversationId", "createdAt");

CREATE UNIQUE INDEX "MobileDevice_orgId_expoPushToken_key"
  ON "MobileDevice"("orgId", "expoPushToken")
  WHERE "expoPushToken" IS NOT NULL;
CREATE UNIQUE INDEX "MobileDevice_orgId_userId_installationId_key"
  ON "MobileDevice"("orgId", "userId", "installationId");
CREATE INDEX "MobileDevice_orgId_driverId_status_idx"
  ON "MobileDevice"("orgId", "driverId", "status");

CREATE UNIQUE INDEX "DriverLocationShare_active_key"
  ON "DriverLocationShare"("orgId", "driverId", "loadId")
  WHERE "status" = 'Active';
CREATE INDEX "DriverLocationShare_orgId_driverId_status_idx"
  ON "DriverLocationShare"("orgId", "driverId", "status");
CREATE INDEX "DriverLocationShare_orgId_loadId_status_idx"
  ON "DriverLocationShare"("orgId", "loadId", "status");

CREATE UNIQUE INDEX "LoadException_orgId_clientMutationId_key"
  ON "LoadException"("orgId", "clientMutationId")
  WHERE "clientMutationId" IS NOT NULL;
CREATE INDEX "LoadException_orgId_loadId_status_reportedAt_idx"
  ON "LoadException"("orgId", "loadId", "status", "reportedAt");
CREATE INDEX "LoadException_orgId_driverId_status_idx"
  ON "LoadException"("orgId", "driverId", "status");

ALTER TABLE "OperationsConversation"
  ADD CONSTRAINT "OperationsConversation_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OperationsConversation_loadId_fkey"
  FOREIGN KEY ("loadId") REFERENCES "Load"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OperationsConversation_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OperationsMessage"
  ADD CONSTRAINT "OperationsMessage_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OperationsMessage_orgId_conversationId_fkey"
  FOREIGN KEY ("orgId", "conversationId")
  REFERENCES "OperationsConversation"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OperationsMessage_authorDriverId_fkey"
  FOREIGN KEY ("authorDriverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MobileDevice"
  ADD CONSTRAINT "MobileDevice_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "MobileDevice_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DriverLocationShare"
  ADD CONSTRAINT "DriverLocationShare_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "DriverLocationShare_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "DriverLocationShare_loadId_fkey"
  FOREIGN KEY ("loadId") REFERENCES "Load"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LoadException"
  ADD CONSTRAINT "LoadException_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LoadException_loadId_fkey"
  FOREIGN KEY ("loadId") REFERENCES "Load"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LoadException_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OperationsConversation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OperationsConversation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "OperationsConversation"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE "OperationsMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OperationsMessage" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "OperationsMessage"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE "MobileDevice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MobileDevice" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "MobileDevice"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE "DriverLocationShare" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DriverLocationShare" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "DriverLocationShare"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE "LoadException" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LoadException" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LoadException"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));
