-- FND-2 (Wave D): notification rules and deliveries.
--
-- Purely ADDITIVE. NotificationRule rows are OVERRIDES of the code default
-- set (src/lib/notifications/vocabulary.ts DEFAULT_LEAD_DAYS: every kind,
-- both channels, 30 and 7 days) so an org that never opened Settings is ON.
-- NotificationDelivery is the single arbiter for "this event fired": the
-- unique (orgId, kind, subjectKey, leadDays) is claimed with INSERT ... ON
-- CONFLICT DO NOTHING (createMany skipDuplicates, C-7 — the same shape as
-- ComplianceAlertSent), and the row doubles as the in-app item and the
-- email log so the deciding fact ("email skipped: not configured") is
-- stored where the operator can see it.
--
-- LOCKSTEP: notifications-lockstep.test.ts asserts the vocabularies here.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'notification rules migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."NotificationRule" (
  "id"        TEXT NOT NULL,
  "orgId"     TEXT NOT NULL,
  "kind"      TEXT NOT NULL,
  "channel"   TEXT NOT NULL,
  "leadDays"  INTEGER NOT NULL,
  "enabled"   BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "NotificationRule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NotificationRule_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Mirrors NOTIFICATION_KINDS / NOTIFICATION_CHANNELS / LEAD_DAY_OPTIONS in vocabulary.ts.
  CONSTRAINT "NotificationRule_kind_check"
    CHECK ("kind" IN ('compliance-expiring', 'maintenance-due', 'insurance-expiring')),
  CONSTRAINT "NotificationRule_channel_check"
    CHECK ("channel" IN ('in-app', 'email')),
  CONSTRAINT "NotificationRule_leadDays_check"
    CHECK ("leadDays" IN (60, 30, 14, 7, 0))
);

CREATE UNIQUE INDEX "NotificationRule_orgId_kind_channel_leadDays_key"
  ON public."NotificationRule"("orgId", "kind", "channel", "leadDays");

ALTER TABLE public."NotificationRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."NotificationRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."NotificationRule"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

CREATE TABLE public."NotificationDelivery" (
  "id"          TEXT NOT NULL,
  "orgId"       TEXT NOT NULL,
  "kind"        TEXT NOT NULL,
  "subjectKey"  TEXT NOT NULL,
  "leadDays"    INTEGER NOT NULL,
  "title"       TEXT NOT NULL,
  "body"        TEXT NOT NULL,
  "href"        TEXT NOT NULL,
  "inApp"       BOOLEAN NOT NULL DEFAULT true,
  "emailStatus" TEXT NOT NULL DEFAULT 'off',
  "recipients"  INTEGER NOT NULL DEFAULT 0,
  "sentAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NotificationDelivery_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "NotificationDelivery_kind_check"
    CHECK ("kind" IN ('compliance-expiring', 'maintenance-due', 'insurance-expiring')),
  -- Mirrors EMAIL_STATUSES in vocabulary.ts.
  CONSTRAINT "NotificationDelivery_emailStatus_check"
    CHECK ("emailStatus" IN ('off', 'pending', 'sent', 'failed', 'skipped-not-configured', 'no-recipients')),
  CONSTRAINT "NotificationDelivery_recipients_check"
    CHECK ("recipients" >= 0)
);

-- The arbiter: one delivery per (kind, subject, leadDays).
CREATE UNIQUE INDEX "NotificationDelivery_orgId_kind_subjectKey_leadDays_key"
  ON public."NotificationDelivery"("orgId", "kind", "subjectKey", "leadDays");
CREATE INDEX "NotificationDelivery_orgId_sentAt_idx" ON public."NotificationDelivery"("orgId", "sentAt");

ALTER TABLE public."NotificationDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."NotificationDelivery" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."NotificationDelivery"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
