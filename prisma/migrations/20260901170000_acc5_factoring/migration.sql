-- ACC-5: tenant-owned Factor master + nullable invoice assignment.
-- Additive and rollback-compatible: older bundles ignore the table/column.
-- Assignment changes invoice remittance only; no advance/fee/reserve ledger
-- and no vendor integration are introduced here.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'ACC-5 migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'Factor'
  ) THEN
    RAISE EXCEPTION 'Factor already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'Financials'
      AND column_name = 'assignedFactorId'
  ) THEN
    RAISE EXCEPTION 'Financials.assignedFactorId already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;
END
$preflight$;

CREATE TABLE public."Factor" (
  "id"                  TEXT NOT NULL,
  "orgId"               TEXT NOT NULL,
  "name"                TEXT NOT NULL,
  "contactEmail"        TEXT,
  "contactPhone"        TEXT,
  "remitToAddress"      TEXT,
  "advanceRatePercent"  DOUBLE PRECISION,
  "feePercent"          DOUBLE PRECISION,
  "recourse"            BOOLEAN NOT NULL DEFAULT true,
  "noaStampFileKey"     TEXT,
  "contractExpiresAt"   TIMESTAMP(3),
  "archivedAt"          TIMESTAMP(3),
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Factor_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Factor_orgId_id_key" UNIQUE ("orgId", "id"),
  CONSTRAINT "Factor_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Factor_advanceRatePercent_check"
    CHECK (
      "advanceRatePercent" IS NULL
      OR ("advanceRatePercent" >= 0 AND "advanceRatePercent" <= 100)
    ),
  CONSTRAINT "Factor_feePercent_check"
    CHECK (
      "feePercent" IS NULL
      OR ("feePercent" >= 0 AND "feePercent" <= 100)
    ),
  CONSTRAINT "Factor_text_check"
    CHECK (
      length(btrim("name")) BETWEEN 1 AND 200
      AND length("contactEmail") <= 320
      AND length("contactPhone") <= 80
      AND length("remitToAddress") <= 2000
      AND length("noaStampFileKey") <= 500
    )
);

-- Archive releases the name for reuse while preserving assignment history.
CREATE UNIQUE INDEX "Factor_orgId_name_active_key"
  ON public."Factor"("orgId", "name")
  WHERE "archivedAt" IS NULL;
CREATE INDEX "Factor_orgId_archivedAt_idx"
  ON public."Factor"("orgId", "archivedAt");

ALTER TABLE public."Financials"
  ADD COLUMN "assignedFactorId" TEXT,
  ADD CONSTRAINT "Financials_orgId_assignedFactorId_fkey"
    FOREIGN KEY ("orgId", "assignedFactorId")
    REFERENCES public."Factor"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Financials_orgId_assignedFactorId_idx"
  ON public."Financials"("orgId", "assignedFactorId");

ALTER TABLE public."Factor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Factor" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Factor"
  FOR SELECT USING (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_insert ON public."Factor"
  FOR INSERT WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_update ON public."Factor"
  FOR UPDATE
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- Production's default privileges historically included DELETE. Factor is an
-- archive-only master, so state the runtime ACL explicitly (shadow DBs have no
-- rls_app role and therefore skip this block).
DO $acl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    GRANT SELECT, INSERT, UPDATE ON public."Factor" TO rls_app;
    REVOKE DELETE ON public."Factor" FROM rls_app;
  END IF;
END
$acl$;

COMMIT;
