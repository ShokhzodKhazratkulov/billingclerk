-- ACC-1: Structured Payment Posting — additive migration.
-- Creates RemittanceBatch + InvoicePayment, adds writeOffCents + a composite parent
-- key to Financials, and backfills the measured legacy receipts. Deployment uses
-- the dry-run/write/dry-run catch-up gate before and after atomic promotion to
-- cover cache-only writes made by the previously promoted bundle during build.
-- Must run as a BYPASSRLS migration role.
BEGIN;

-- Keep the ACCESS EXCLUSIVE column-add lock short. The later table creation and
-- counted backfill run in a separate transaction, so Financials is not held for
-- the duration of the entire migration.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'ACC-1 migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

DO $guard_tables$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'InvoicePayment'
  ) THEN
    RAISE EXCEPTION 'InvoicePayment already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;
END
$guard_tables$;

ALTER TABLE public."Financials" ADD COLUMN IF NOT EXISTS "writeOffCents" INTEGER;
COMMIT;

-- This small parent-key build is intentionally outside the long transaction.
-- It may briefly block writers, but it does not retain that lock through the
-- child-table DDL and backfill.
SET lock_timeout = '5s';
CREATE UNIQUE INDEX IF NOT EXISTS "Financials_orgId_id_key"
  ON public."Financials"("orgId", "id");
RESET lock_timeout;

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard_tables$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'InvoicePayment'
  ) THEN
    RAISE EXCEPTION 'InvoicePayment already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;
END
$guard_tables$;

CREATE TABLE public."RemittanceBatch" (
  "id"               TEXT NOT NULL,
  "orgId"            TEXT NOT NULL,
  "requestId"        TEXT NOT NULL,
  "customerId"       TEXT,
  "payerLabel"       TEXT NOT NULL,
  "batchReference"   TEXT,
  "receivedDate"     TIMESTAMP(3) NOT NULL,
  "statedTotalCents" INTEGER NOT NULL,
  "method"           TEXT NOT NULL,
  "sourceDocumentId" TEXT,
  "status"           TEXT NOT NULL DEFAULT 'open',
  "voidedAt"         TIMESTAMP(3),
  "voidReason"       TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RemittanceBatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RemittanceBatch_orgId_requestId_key" UNIQUE ("orgId", "requestId"),
  CONSTRAINT "RemittanceBatch_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "RemittanceBatch_orgId_customerId_fkey"
    FOREIGN KEY ("orgId", "customerId") REFERENCES public."Customer"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RemittanceBatch_method_check"
    CHECK ("method" IN ('check','ach','wire','card','cash','cod','factor-advance','offset','unknown')),
  CONSTRAINT "RemittanceBatch_status_check"
    CHECK ("status" IN ('open','balanced','discrepant','voided')),
  CONSTRAINT "RemittanceBatch_statedTotalCents_check"
    CHECK ("statedTotalCents" > 0),
  CONSTRAINT "RemittanceBatch_requestId_check"
    CHECK (length(trim("requestId")) BETWEEN 8 AND 200),
  CONSTRAINT "RemittanceBatch_payerLabel_check"
    CHECK (length(trim("payerLabel")) > 0),
  CONSTRAINT "RemittanceBatch_void_check"
    CHECK (
      ("status" <> 'voided' AND "voidedAt" IS NULL AND "voidReason" IS NULL)
      OR (
        "status" = 'voided'
        AND "voidedAt" IS NOT NULL
        AND "voidReason" IS NOT NULL
        AND length(trim("voidReason")) > 0
      )
    )
);
CREATE UNIQUE INDEX "RemittanceBatch_orgId_id_key" ON public."RemittanceBatch"("orgId", "id");
CREATE INDEX "RemittanceBatch_orgId_status_receivedDate_idx" ON public."RemittanceBatch"("orgId", "status", "receivedDate");
CREATE INDEX "RemittanceBatch_orgId_customerId_receivedDate_idx" ON public."RemittanceBatch"("orgId", "customerId", "receivedDate");
ALTER TABLE public."RemittanceBatch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RemittanceBatch" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."RemittanceBatch"
  FOR SELECT USING (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_insert ON public."RemittanceBatch"
  FOR INSERT WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_update ON public."RemittanceBatch"
  FOR UPDATE
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

CREATE TABLE public."InvoicePayment" (
  "id"                 TEXT NOT NULL,
  "orgId"              TEXT NOT NULL,
  "requestId"          TEXT NOT NULL,
  "financialsId"       TEXT NOT NULL,
  "remittanceBatchId"  TEXT,
  "paymentEvidenceId"  TEXT,
  "claimId"            TEXT,
  "reversesPaymentId"  TEXT,
  "amountCents"        INTEGER NOT NULL,
  "feeCents"           INTEGER,
  "direction"          TEXT NOT NULL,
  "method"             TEXT NOT NULL,
  "referenceNumber"    TEXT,
  "receivedDate"       TIMESTAMP(3) NOT NULL,
  "shortPayReasonCode" TEXT,
  "shortPayNotes"      TEXT,
  "actorKind"          TEXT NOT NULL,
  "postedByUserId"     TEXT,
  "postedByEmail"      TEXT,
  "voidedAt"           TIMESTAMP(3),
  "voidReason"         TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvoicePayment_pkey" PRIMARY KEY ("id"),
  -- Required inside CREATE TABLE so the same-table composite reversal FK has
  -- a referenced key at definition time (an index created afterward is too late).
  CONSTRAINT "InvoicePayment_orgId_id_key" UNIQUE ("orgId", "id"),
  CONSTRAINT "InvoicePayment_orgId_requestId_key" UNIQUE ("orgId", "requestId"),
  CONSTRAINT "InvoicePayment_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "InvoicePayment_orgId_financialsId_fkey"
    FOREIGN KEY ("orgId", "financialsId") REFERENCES public."Financials"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InvoicePayment_orgId_remittanceBatchId_fkey"
    FOREIGN KEY ("orgId", "remittanceBatchId") REFERENCES public."RemittanceBatch"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InvoicePayment_orgId_claimId_fkey"
    FOREIGN KEY ("orgId", "claimId") REFERENCES public."Claim"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InvoicePayment_orgId_reversesPaymentId_fkey"
    FOREIGN KEY ("orgId", "reversesPaymentId") REFERENCES public."InvoicePayment"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InvoicePayment_direction_check"
    CHECK ("direction" IN ('receipt','shortpay','adjustment','reversal')),
  CONSTRAINT "InvoicePayment_method_check"
    CHECK ("method" IN ('check','ach','wire','card','cash','cod','factor-advance','offset','unknown')),
  CONSTRAINT "InvoicePayment_actorKind_check"
    CHECK ("actorKind" IN ('user','recon-agent','telegram','qbo','backfill')),
  CONSTRAINT "InvoicePayment_shortPayReasonCode_check"
    CHECK (
      "shortPayReasonCode" IS NULL OR
      "shortPayReasonCode" IN ('damage-chargeback','late-fee','rate-dispute','detention-denied','duplicate-offset','fuel-advance-offset','unknown')
    ),
  CONSTRAINT "InvoicePayment_amountCents_check" CHECK ("amountCents" > 0),
  CONSTRAINT "InvoicePayment_requestId_check"
    CHECK (length(trim("requestId")) BETWEEN 8 AND 200),
  CONSTRAINT "InvoicePayment_feeCents_check"
    CHECK ("feeCents" IS NULL OR ("feeCents" >= 0 AND "feeCents" <= "amountCents")),
  CONSTRAINT "InvoicePayment_shortpay_reason_required_check"
    CHECK ("direction" <> 'shortpay' OR "shortPayReasonCode" IS NOT NULL),
  CONSTRAINT "InvoicePayment_shortpay_reason_forbidden_check"
    CHECK ("direction" = 'shortpay' OR "shortPayReasonCode" IS NULL),
  CONSTRAINT "InvoicePayment_reversal_id_check"
    CHECK (("direction" = 'reversal') = ("reversesPaymentId" IS NOT NULL)),
  CONSTRAINT "InvoicePayment_void_shape_check"
    CHECK (
      (
        "direction" = 'reversal'
        AND "voidedAt" IS NULL
        AND "voidReason" IS NOT NULL
        AND length(trim("voidReason")) > 0
      )
      OR (
        "direction" <> 'reversal'
        AND (
          ("voidedAt" IS NULL AND "voidReason" IS NULL)
          OR (
            "voidedAt" IS NOT NULL
            AND "voidReason" IS NOT NULL
            AND length(trim("voidReason")) > 0
          )
        )
      )
    ),
  CONSTRAINT "InvoicePayment_user_email_check"
    CHECK (
      ("actorKind" = 'user' AND "postedByEmail" IS NOT NULL AND length(trim("postedByEmail")) > 0)
      OR (
        "actorKind" <> 'user'
        AND "postedByEmail" IS NULL
        AND "postedByUserId" IS NULL
      )
    ),
  CONSTRAINT "InvoicePayment_fee_receipt_only_check"
    CHECK ("feeCents" IS NULL OR "direction" = 'receipt'),
  CONSTRAINT "InvoicePayment_claim_damage_only_check"
    CHECK (
      "claimId" IS NULL
      OR ("direction" = 'shortpay' AND "shortPayReasonCode" = 'damage-chargeback')
    ),
  CONSTRAINT "InvoicePayment_recon_evidence_check"
    CHECK ("actorKind" <> 'recon-agent' OR "paymentEvidenceId" IS NOT NULL)
);

CREATE UNIQUE INDEX "InvoicePayment_orgId_reversesPaymentId_key"
  ON public."InvoicePayment"("orgId", "reversesPaymentId");
CREATE UNIQUE INDEX "InvoicePayment_active_evidence_key"
  ON public."InvoicePayment"("orgId", "paymentEvidenceId")
  WHERE "voidedAt" IS NULL
    AND "direction" <> 'reversal'
    AND "paymentEvidenceId" IS NOT NULL;
CREATE INDEX "InvoicePayment_orgId_financialsId_voidedAt_idx" ON public."InvoicePayment"("orgId", "financialsId", "voidedAt");
CREATE INDEX "InvoicePayment_orgId_remittanceBatchId_idx" ON public."InvoicePayment"("orgId", "remittanceBatchId");
CREATE INDEX "InvoicePayment_orgId_claimId_idx" ON public."InvoicePayment"("orgId", "claimId");
CREATE INDEX "InvoicePayment_orgId_receivedDate_idx" ON public."InvoicePayment"("orgId", "receivedDate");

ALTER TABLE public."InvoicePayment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InvoicePayment" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InvoicePayment"
  FOR SELECT USING (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_insert ON public."InvoicePayment"
  FOR INSERT WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_update ON public."InvoicePayment"
  FOR UPDATE
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- Economic rows are append-only: the only permitted update is the one-way
-- soft-void pair. Reversal rows are immutable audit facts. This trigger is the
-- database backstop beneath the application writer and RLS role.
CREATE FUNCTION public.guard_invoice_payment_update()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_invoice_payment_update$
BEGIN
  IF OLD."direction" = 'reversal' THEN
    RAISE EXCEPTION 'InvoicePayment reversal rows are immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."orgId" IS DISTINCT FROM OLD."orgId"
    OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
    OR NEW."financialsId" IS DISTINCT FROM OLD."financialsId"
    OR NEW."remittanceBatchId" IS DISTINCT FROM OLD."remittanceBatchId"
    OR NEW."paymentEvidenceId" IS DISTINCT FROM OLD."paymentEvidenceId"
    OR NEW."claimId" IS DISTINCT FROM OLD."claimId"
    OR NEW."reversesPaymentId" IS DISTINCT FROM OLD."reversesPaymentId"
    OR NEW."amountCents" IS DISTINCT FROM OLD."amountCents"
    OR NEW."feeCents" IS DISTINCT FROM OLD."feeCents"
    OR NEW."direction" IS DISTINCT FROM OLD."direction"
    OR NEW."method" IS DISTINCT FROM OLD."method"
    OR NEW."referenceNumber" IS DISTINCT FROM OLD."referenceNumber"
    OR NEW."receivedDate" IS DISTINCT FROM OLD."receivedDate"
    OR NEW."shortPayReasonCode" IS DISTINCT FROM OLD."shortPayReasonCode"
    OR NEW."shortPayNotes" IS DISTINCT FROM OLD."shortPayNotes"
    OR NEW."actorKind" IS DISTINCT FROM OLD."actorKind"
    OR NEW."postedByUserId" IS DISTINCT FROM OLD."postedByUserId"
    OR NEW."postedByEmail" IS DISTINCT FROM OLD."postedByEmail"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'InvoicePayment economic fields are immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."voidedAt" IS NOT NULL
    OR NEW."voidedAt" IS NULL
    OR NEW."voidReason" IS NULL
    OR length(trim(NEW."voidReason")) = 0
  THEN
    RAISE EXCEPTION 'InvoicePayment permits only a one-way soft void' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$guard_invoice_payment_update$;

CREATE TRIGGER "InvoicePayment_append_only"
  BEFORE UPDATE ON public."InvoicePayment"
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_payment_update();

-- Batch identity and stated economics are immutable. Runtime UPDATE exists only
-- for resolving an optional customer, recomputing the derived status, or making
-- the one-way terminal void transition. The trigger independently derives the
-- only valid non-void status from active receipt rows.
CREATE FUNCTION public.guard_remittance_batch_update()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_remittance_batch_update$
DECLARE
  v_receipt_count INTEGER;
  v_receipt_total BIGINT;
  v_expected_status TEXT;
BEGIN
  IF OLD."status" = 'voided' OR OLD."voidedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'RemittanceBatch voided rows are immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."orgId" IS DISTINCT FROM OLD."orgId"
    OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
    OR NEW."payerLabel" IS DISTINCT FROM OLD."payerLabel"
    OR NEW."batchReference" IS DISTINCT FROM OLD."batchReference"
    OR NEW."receivedDate" IS DISTINCT FROM OLD."receivedDate"
    OR NEW."statedTotalCents" IS DISTINCT FROM OLD."statedTotalCents"
    OR NEW."method" IS DISTINCT FROM OLD."method"
    OR NEW."sourceDocumentId" IS DISTINCT FROM OLD."sourceDocumentId"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'RemittanceBatch economic fields are immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'voided' THEN
    IF NEW."voidedAt" IS NULL
      OR NEW."voidReason" IS NULL
      OR length(trim(NEW."voidReason")) = 0
    THEN
      RAISE EXCEPTION 'RemittanceBatch void requires a timestamp and reason' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."voidedAt" IS NOT NULL OR NEW."voidReason" IS NOT NULL THEN
    RAISE EXCEPTION 'RemittanceBatch permits only a one-way terminal void' USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*)::INTEGER, COALESCE(SUM(p."amountCents"), 0)
    INTO v_receipt_count, v_receipt_total
  FROM public."InvoicePayment" p
  WHERE p."orgId" = OLD."orgId"
    AND p."remittanceBatchId" = OLD."id"
    AND p."direction" = 'receipt'
    AND p."voidedAt" IS NULL;

  v_expected_status := CASE
    WHEN v_receipt_count = 0 THEN 'open'
    WHEN v_receipt_total = OLD."statedTotalCents" THEN 'balanced'
    ELSE 'discrepant'
  END;

  IF NEW."status" IS DISTINCT FROM v_expected_status THEN
    RAISE EXCEPTION 'RemittanceBatch status % does not match derived status %',
      NEW."status", v_expected_status USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$guard_remittance_batch_update$;

CREATE TRIGGER "RemittanceBatch_guarded_update"
  BEFORE UPDATE ON public."RemittanceBatch"
  FOR EACH ROW EXECUTE FUNCTION public.guard_remittance_batch_update();

-- RLS policy and table authorization are independent PostgreSQL controls.
-- Production's default privileges normally grant new owner-created tables, but
-- clean databases and changed migration owners cannot rely on that ambient
-- state (D-2026-0812-23 recurrence). Grant exactly the commands exposed by the
-- policies; retained payment history and batches deliberately have no DELETE.
DO $runtime_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    GRANT SELECT, INSERT, UPDATE ON public."InvoicePayment" TO rls_app;
    GRANT SELECT, INSERT, UPDATE ON public."RemittanceBatch" TO rls_app;
    REVOKE DELETE ON public."InvoicePayment" FROM rls_app;
    REVOKE DELETE ON public."RemittanceBatch" FROM rls_app;
  END IF;
END
$runtime_grants$;

-- Canonical writers in the newly promoted bundle remain fail-closed until the
-- post-promotion catch-up has run after the previous deployment drained. The
-- release-only reconciler flips this global operational gate; old bundles do
-- not know about it and therefore continue to write only the legacy cache.
INSERT INTO public."AppConfig" (id, key, value, "isSecret", "updatedAt")
VALUES (
  'acc1paymentledgercutover',
  'acc1:payment-ledger:canonical-writes',
  'disabled',
  TRUE,
  CURRENT_TIMESTAMP
);

-- Step 4: Counted legacy backfill (B-3)
-- One receipt per Financials row where paidAmountCents IS NOT NULL (289 rows measured).
-- Fails if any qualifying row lacks paidDate (measured: 289/289 have one).
-- Materialize and lock the qualifying rows in ONE statement. Later statements
-- never rescan live membership under READ COMMITTED: a null cache that becomes
-- paid afterward belongs to the promotion catch-up sweep, while every row in
-- this exact source set stays locked through recompute and validation.
CREATE TEMP TABLE pg_temp.acc1_backfill_source (
  id                 TEXT NOT NULL,
  "orgId"            TEXT NOT NULL,
  "paidAmountCents"  INTEGER NOT NULL,
  "paidDate"         TIMESTAMP(3),
  "paymentReference" TEXT,
  PRIMARY KEY ("orgId", id)
) ON COMMIT DROP;

INSERT INTO pg_temp.acc1_backfill_source (
  id, "orgId", "paidAmountCents", "paidDate", "paymentReference"
)
SELECT
  f.id, f."orgId", f."paidAmountCents", f."paidDate", f."paymentReference"
FROM public."Financials" f
WHERE f."paidAmountCents" IS NOT NULL
ORDER BY f."orgId", f.id
FOR UPDATE;

DO $backfill$
DECLARE
  v_source_count INTEGER;
  v_inserted     INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_source_count
  FROM pg_temp.acc1_backfill_source;

  IF EXISTS (
    SELECT 1 FROM pg_temp.acc1_backfill_source
    WHERE "paidDate" IS NULL
  ) THEN
    RAISE EXCEPTION 'ACC-1 backfill: qualifying Financials row lacks paidDate -- migration aborted'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_temp.acc1_backfill_source
    WHERE "paidAmountCents" <= 0
  ) THEN
    RAISE EXCEPTION 'ACC-1 backfill: qualifying Financials amount is not positive -- migration aborted'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public."InvoicePayment" (
    "id", "orgId", "requestId", "financialsId",
    "amountCents", "direction", "method",
    "referenceNumber", "receivedDate", "actorKind", "createdAt"
  )
  SELECT
    'bf' || substr(md5(f."orgId" || '|' || f."id"), 1, 24),
    f."orgId", 'acc1-backfill:' || md5(f."orgId" || '|' || f."id"), f."id",
    f."paidAmountCents", 'receipt', 'unknown',
    f."paymentReference", f."paidDate", 'backfill',
    CURRENT_TIMESTAMP
  FROM pg_temp.acc1_backfill_source f;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted <> v_source_count THEN
    RAISE EXCEPTION 'ACC-1 backfill: inserted % rows but expected %', v_inserted, v_source_count
      USING ERRCODE = 'P0001';
  END IF;

  RAISE NOTICE 'ACC-1 backfill: % source rows, % inserted OK', v_source_count, v_inserted;
END
$backfill$;

-- Step 5: Recompute caches from ledger rows.
-- paidAmountCents = sum of active receipts; writeOffCents = sum of active write-offs.
-- For the backfill population: paidAmountCents keeps its value, writeOffCents = 0.
UPDATE public."Financials" f
SET
  "paidAmountCents" = COALESCE((
    SELECT SUM(p."amountCents") FROM public."InvoicePayment" p
    WHERE p."orgId" = f."orgId" AND p."financialsId" = f."id"
      AND p."direction" = 'receipt' AND p."voidedAt" IS NULL
  ), 0),
  "writeOffCents" = COALESCE((
    SELECT SUM(p."amountCents") FROM public."InvoicePayment" p
    WHERE p."orgId" = f."orgId" AND p."financialsId" = f."id"
      AND p."direction" IN ('shortpay', 'adjustment') AND p."voidedAt" IS NULL
  ), 0)
WHERE EXISTS (
  SELECT 1 FROM pg_temp.acc1_backfill_source s
  WHERE s."orgId" = f."orgId" AND s.id = f."id"
);

-- Step 6: Post-recompute integrity validation
DO $validate$
DECLARE
  v_source_count  INTEGER;
  v_payment_count INTEGER;
  v_cache_drift   INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_source_count
  FROM pg_temp.acc1_backfill_source;

  SELECT COUNT(*) INTO v_payment_count
  FROM public."InvoicePayment" p
  JOIN pg_temp.acc1_backfill_source s
    ON s."orgId" = p."orgId" AND s.id = p."financialsId"
  WHERE p."actorKind" = 'backfill' AND p."voidedAt" IS NULL;

  SELECT COUNT(*) INTO v_cache_drift
  FROM public."Financials" f
  JOIN pg_temp.acc1_backfill_source s
    ON s."orgId" = f."orgId" AND s.id = f."id"
  WHERE f."paidAmountCents" <> COALESCE((
      SELECT SUM(p."amountCents") FROM public."InvoicePayment" p
      WHERE p."orgId" = f."orgId" AND p."financialsId" = f."id"
        AND p."direction" = 'receipt' AND p."voidedAt" IS NULL
    ), 0);

  IF v_payment_count <> v_source_count THEN
    RAISE EXCEPTION 'ACC-1 validate: active backfill rows % != source count %',
      v_payment_count, v_source_count USING ERRCODE = 'P0001';
  END IF;

  IF v_cache_drift > 0 THEN
    RAISE EXCEPTION 'ACC-1 validate: % rows have cache drift after recompute',
      v_cache_drift USING ERRCODE = 'P0001';
  END IF;

  RAISE NOTICE 'ACC-1 validate: source=%, payments=%, drift=% -- ALL CLEAR',
    v_source_count, v_payment_count, v_cache_drift;
END
$validate$;

-- Step 7: Database-enforced cutover and rollback fences.
--
-- The process environment is not an authority boundary: a CLI, worker, or old
-- deployment can run without VERCEL_ENV. PostgreSQL therefore owns the gate.
-- The release reconciler may cross the disabled gate only when BOTH conditions
-- hold: it marks the current transaction and it is running as BYPASSRLS.
-- Runtime receives only this boolean reader, never SELECT on global AppConfig
-- (which can contain unrelated platform secrets).
CREATE FUNCTION public.acc1_canonical_writes_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $acc1_canonical_writes_enabled$
  SELECT EXISTS (
    SELECT 1
    FROM public."AppConfig"
    WHERE key = 'acc1:payment-ledger:canonical-writes'
      AND value = 'enabled'
  )
$acc1_canonical_writes_enabled$;

REVOKE ALL ON FUNCTION public.acc1_canonical_writes_enabled() FROM PUBLIC;
DO $acc1_gate_reader_grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    GRANT EXECUTE ON FUNCTION public.acc1_canonical_writes_enabled() TO rls_app;
  END IF;
END
$acc1_gate_reader_grant$;

CREATE FUNCTION public.acc1_operator_reconcile_authorized()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $acc1_operator_reconcile_authorized$
  SELECT
    COALESCE(current_setting('app.acc1_reconcile', TRUE), '') = 'on'
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles
      WHERE rolname = SESSION_USER AND (rolsuper OR rolbypassrls)
    )
$acc1_operator_reconcile_authorized$;

CREATE FUNCTION public.guard_acc1_ledger_cutover()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_acc1_ledger_cutover$
BEGIN
  IF NOT public.acc1_canonical_writes_enabled()
    AND NOT public.acc1_operator_reconcile_authorized()
  THEN
    RAISE EXCEPTION 'ACC-1 canonical payment writes are disabled'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END
$guard_acc1_ledger_cutover$;

CREATE TRIGGER "InvoicePayment_cutover_gate"
  BEFORE INSERT OR UPDATE ON public."InvoicePayment"
  FOR EACH ROW EXECUTE FUNCTION public.guard_acc1_ledger_cutover();

CREATE TRIGGER "RemittanceBatch_cutover_gate"
  BEFORE INSERT OR UPDATE ON public."RemittanceBatch"
  FOR EACH ROW EXECUTE FUNCTION public.guard_acc1_ledger_cutover();

-- The gate is an operator-owned, one-way switch. This protects it beneath the
-- generic AppConfig API and prevents a rollback from silently re-enabling old
-- cache-only payment writers after canonical rows have begun to land.
CREATE FUNCTION public.guard_acc1_cutover_config()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_acc1_cutover_config$
DECLARE
  v_key TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_key := NEW.key;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.key = 'acc1:payment-ledger:canonical-writes'
      OR NEW.key = 'acc1:payment-ledger:canonical-writes'
    THEN
      v_key := 'acc1:payment-ledger:canonical-writes';
    END IF;
  ELSE
    v_key := OLD.key;
  END IF;

  IF v_key IS DISTINCT FROM 'acc1:payment-ledger:canonical-writes' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF NOT public.acc1_operator_reconcile_authorized() THEN
    RAISE EXCEPTION 'ACC-1 cutover gate is operator-managed'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACC-1 cutover gate cannot be deleted'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.key IS DISTINCT FROM 'acc1:payment-ledger:canonical-writes'
    OR NEW."isSecret" IS DISTINCT FROM TRUE
    OR NEW.value NOT IN ('disabled', 'enabled')
  THEN
    RAISE EXCEPTION 'ACC-1 cutover gate has an invalid shape'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
    AND OLD.value = 'enabled'
    AND NEW.value IS DISTINCT FROM 'enabled'
  THEN
    RAISE EXCEPTION 'ACC-1 cutover activation is irreversible'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END
$guard_acc1_cutover_config$;

CREATE TRIGGER "AppConfig_acc1_cutover_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."AppConfig"
  FOR EACH ROW EXECUTE FUNCTION public.guard_acc1_cutover_config();

-- After activation, legacy bundles must not be able to mutate the payment
-- cache, payment reference, or Paid/uninvoice transitions. The new bundle
-- marks its transaction only after reading an enabled gate. The release
-- reconciler has the independent BYPASSRLS + operator marker above. Ordinary
-- non-payment invoice lifecycle updates remain legal.
CREATE FUNCTION public.guard_acc1_financials_rollback()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_acc1_financials_rollback$
DECLARE
  v_has_active_economic BOOLEAN := FALSE;
  v_sensitive BOOLEAN := FALSE;
BEGIN
  IF NOT public.acc1_canonical_writes_enabled() THEN
    RETURN NEW;
  END IF;

  -- A stale pre-ACC-1 load-create bundle can insert a Financials row already
  -- carrying paid cache state. UPDATE-only fencing would miss that write
  -- entirely, leaving money with no durable ledger row after activation.
  IF TG_OP = 'INSERT' THEN
    IF (
      NEW."invoiceStatus" = 'Paid'
      OR NEW."paidAmountCents" IS NOT NULL
      OR NEW."writeOffCents" IS NOT NULL
      OR NEW."paidDate" IS NOT NULL
      OR NEW."paymentReference" IS NOT NULL
    )
      AND COALESCE(current_setting('app.acc1_canonical_write', TRUE), '') <> 'on'
      AND NOT public.acc1_operator_reconcile_authorized()
    THEN
      RAISE EXCEPTION 'ACC-1 legacy payment insert is fenced after activation'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  v_sensitive :=
    NEW."paidAmountCents" IS DISTINCT FROM OLD."paidAmountCents"
    OR NEW."writeOffCents" IS DISTINCT FROM OLD."writeOffCents"
    OR NEW."paidDate" IS DISTINCT FROM OLD."paidDate"
    OR NEW."paymentReference" IS DISTINCT FROM OLD."paymentReference";

  IF NEW."grossRate" IS DISTINCT FROM OLD."grossRate"
    OR NEW."invoiceStatus" IS DISTINCT FROM OLD."invoiceStatus"
    OR NEW."invoiceNumber" IS DISTINCT FROM OLD."invoiceNumber"
  THEN
    SELECT EXISTS (
      SELECT 1
      FROM public."InvoicePayment" p
      WHERE p."orgId" = OLD."orgId"
        AND p."financialsId" = OLD.id
        AND p.direction <> 'reversal'
        AND p."voidedAt" IS NULL
    ) INTO v_has_active_economic;

    v_sensitive := v_sensitive
      OR (NEW."grossRate" IS DISTINCT FROM OLD."grossRate" AND v_has_active_economic)
      OR (
        NEW."invoiceStatus" IS DISTINCT FROM OLD."invoiceStatus"
        AND (
          NEW."invoiceStatus" = 'Paid'
          OR OLD."invoiceStatus" = 'Paid'
          OR (NEW."invoiceStatus" = 'Pending' AND v_has_active_economic)
        )
      )
      OR (
        NEW."invoiceNumber" IS DISTINCT FROM OLD."invoiceNumber"
        AND v_has_active_economic
        -- Numbering an invoice for the first time is a supported lifecycle
        -- transition and does not rewrite ledger economics. Clearing or
        -- replacing an existing number remains fenced.
        AND NOT (OLD."invoiceNumber" IS NULL AND NEW."invoiceNumber" IS NOT NULL)
      );
  END IF;

  IF v_sensitive
    AND COALESCE(current_setting('app.acc1_canonical_write', TRUE), '') <> 'on'
    AND NOT public.acc1_operator_reconcile_authorized()
  THEN
    RAISE EXCEPTION 'ACC-1 legacy payment mutation is fenced after activation'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END
$guard_acc1_financials_rollback$;

CREATE TRIGGER "Financials_acc1_rollback_fence"
  BEFORE INSERT OR UPDATE ON public."Financials"
  FOR EACH ROW EXECUTE FUNCTION public.guard_acc1_financials_rollback();

COMMIT;
