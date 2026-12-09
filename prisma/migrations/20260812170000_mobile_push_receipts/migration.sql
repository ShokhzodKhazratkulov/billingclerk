-- Expo returns an immediate send ticket, then a terminal APNs receipt later.
-- Persist that follow-up boundary so an HTTP 200 cannot silently hide an
-- invalid provider credential or a permanently unregistered device.
BEGIN;

CREATE TABLE public."MobilePushReceipt" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "expoPushToken" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "checkedAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MobilePushReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MobilePushReceipt_status_check"
      CHECK ("status" IN ('Pending', 'Ok', 'Error', 'Missing')),
    CONSTRAINT "MobilePushReceipt_attempts_check" CHECK ("attempts" >= 0)
);

CREATE UNIQUE INDEX "MobilePushReceipt_orgId_receiptId_key"
  ON public."MobilePushReceipt"("orgId", "receiptId");
CREATE INDEX "MobilePushReceipt_orgId_status_availableAt_idx"
  ON public."MobilePushReceipt"("orgId", "status", "availableAt");

ALTER TABLE public."MobilePushReceipt"
  ADD CONSTRAINT "MobilePushReceipt_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."MobilePushReceipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MobilePushReceipt" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."MobilePushReceipt"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

-- Production runtime connects as rls_app. RLS policies constrain rows but do
-- not grant table privileges; without this grant every receipt read/write
-- fails at the permission boundary before the policy can run. Shadow databases
-- may not define the role, so keep the migration portable.
DO $grant$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app'
  ) THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON TABLE public."MobilePushReceipt" TO rls_app;
  END IF;
END
$grant$;

COMMIT;
