-- NotificationLog: billing-cron send-idempotency ledger. The cron claims
-- (orgId, kind, dedupeKey) BEFORE sending; the UNIQUE makes a double-fired
-- cron's second claim a P2002 no-op, so brokers can never receive duplicate
-- past-due reminder emails from an overlapping/retried invocation.

-- CreateTable
CREATE TABLE "NotificationLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NotificationLog_orgId_kind_dedupeKey_key" ON "NotificationLog"("orgId", "kind", "dedupeKey");
CREATE INDEX "NotificationLog_orgId_createdAt_idx" ON "NotificationLog"("orgId", "createdAt");

-- AddForeignKey
ALTER TABLE "NotificationLog" ADD CONSTRAINT "NotificationLog_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS: every orgId table ships with FORCE RLS + tenant_isolation in the SAME
-- migration that creates it (rls-coverage.test.ts enforces this in CI).
ALTER TABLE "NotificationLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NotificationLog" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "NotificationLog"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));
