-- ACC-6: typed load accessorial ledger + canonical invoice projection.
-- Additive and rollback-compatible: older bundles ignore both additions.
-- Must run as a BYPASSRLS migration role.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'ACC-6 migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'LoadAccessorial'
  ) THEN
    RAISE EXCEPTION 'LoadAccessorial already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'Financials'
      AND column_name = 'invoiceAccessorialCents'
  ) THEN
    RAISE EXCEPTION 'Financials.invoiceAccessorialCents already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'OrderFinancials'
      AND column_name = 'invoiceAccessorialCents'
  ) THEN
    RAISE EXCEPTION 'OrderFinancials.invoiceAccessorialCents already exists -- partially applied?'
      USING ERRCODE = 'P0001';
  END IF;
END
$preflight$;

ALTER TABLE public."Financials"
  ADD COLUMN "invoiceAccessorialCents" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Financials_invoiceAccessorialCents_check"
    CHECK ("invoiceAccessorialCents" >= 0);

ALTER TABLE public."OrderFinancials"
  ADD COLUMN "invoiceAccessorialCents" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "OrderFinancials_invoiceAccessorialCents_check"
    CHECK ("invoiceAccessorialCents" >= 0);

-- The accessorial's optional vehicle must be active on the same load. `id` is
-- globally unique already; this redundant composite key exists to make that
-- business relationship enforceable as a same-tenant/same-load FK.
ALTER TABLE public."Vehicle"
  ADD CONSTRAINT "Vehicle_orgId_assignedLoadId_id_key"
  UNIQUE ("orgId", "assignedLoadId", "id");

CREATE TABLE public."LoadAccessorial" (
  "id"                TEXT NOT NULL,
  "orgId"             TEXT NOT NULL,
  "loadId"            TEXT NOT NULL,
  "vehicleId"         TEXT,
  "kind"              TEXT NOT NULL,
  "amountCents"       INTEGER NOT NULL,
  "billable"          BOOLEAN NOT NULL DEFAULT false,
  "brokerApproved"    BOOLEAN NOT NULL DEFAULT false,
  "approvalReference" TEXT,
  "notes"             TEXT,
  "voidedAt"          TIMESTAMP(3),
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LoadAccessorial_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LoadAccessorial_orgId_id_key" UNIQUE ("orgId", "id"),
  CONSTRAINT "LoadAccessorial_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "LoadAccessorial_orgId_loadId_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LoadAccessorial_orgId_loadId_vehicleId_fkey"
    FOREIGN KEY ("orgId", "loadId", "vehicleId")
      REFERENCES public."Vehicle"("orgId", "assignedLoadId", "id")
      ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LoadAccessorial_kind_check"
    CHECK ("kind" IN ('detention','storage','extra-stop','inop-winch','enclosed','lumper','toll','other')),
  CONSTRAINT "LoadAccessorial_amountCents_check"
    CHECK ("amountCents" > 0),
  CONSTRAINT "LoadAccessorial_approval_check"
    CHECK (
      NOT "brokerApproved"
      OR (
        "approvalReference" IS NOT NULL
        AND length(trim("approvalReference")) > 0
      )
    ),
  CONSTRAINT "LoadAccessorial_text_length_check"
    CHECK (
      length("approvalReference") <= 500
      AND length("notes") <= 500
    )
);

-- One active charge for a given kind and optional vehicle. PostgreSQL 18's
-- NULLS NOT DISTINCT makes the per-load (vehicleId NULL) case unique too.
CREATE UNIQUE INDEX "LoadAccessorial_active_kind_vehicle_key"
  ON public."LoadAccessorial"("orgId", "loadId", "kind", "vehicleId")
  NULLS NOT DISTINCT
  WHERE "voidedAt" IS NULL;
CREATE INDEX "LoadAccessorial_orgId_loadId_voidedAt_idx"
  ON public."LoadAccessorial"("orgId", "loadId", "voidedAt");
CREATE INDEX "LoadAccessorial_orgId_vehicleId_idx"
  ON public."LoadAccessorial"("orgId", "vehicleId");

ALTER TABLE public."LoadAccessorial" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."LoadAccessorial" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."LoadAccessorial"
  FOR SELECT USING (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_insert ON public."LoadAccessorial"
  FOR INSERT WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_update ON public."LoadAccessorial"
  FOR UPDATE
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- Serialize every accessorial mutation on the same Financials row that invoice
-- creation locks. Once billed, the invoice lines are immutable. This closes the
-- insert-vs-invoice race at the database boundary, not just in the UI.
CREATE OR REPLACE FUNCTION public.guard_load_accessorial_write()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_load_accessorial_write$
DECLARE
  v_status TEXT;
  v_invoice_number TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."orgId" IS DISTINCT FROM OLD."orgId"
    OR NEW."loadId" IS DISTINCT FROM OLD."loadId"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR (OLD."voidedAt" IS NOT NULL AND NEW."voidedAt" IS DISTINCT FROM OLD."voidedAt")
  ) THEN
    RAISE EXCEPTION 'LoadAccessorial identity and completed voids are immutable'
      USING ERRCODE = '23514';
  END IF;

  SELECT f."invoiceStatus", f."invoiceNumber"
    INTO v_status, v_invoice_number
  FROM public."Financials" f
  JOIN public."Load" financial_load
    ON financial_load."orgId" = f."orgId" AND financial_load.id = f."loadId"
  JOIN public."Load" target_load
    ON target_load."orgId" = NEW."orgId" AND target_load.id = NEW."loadId"
  WHERE f."orgId" = NEW."orgId"
    AND (
      f."loadId" = NEW."loadId"
      OR (
        target_load."orderId" IS NOT NULL
        AND financial_load."orderId" = target_load."orderId"
      )
    )
  ORDER BY (f."loadId" = NEW."loadId") DESC
  LIMIT 1
  FOR UPDATE OF f;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LoadAccessorial requires load Financials before money can be recorded'
      USING ERRCODE = '23503';
  END IF;

  IF v_invoice_number IS NOT NULL
     OR v_status IN ('Invoiced','Sent','Overdue','Paid') THEN
    RAISE EXCEPTION 'A billed invoice freezes its accessorial ledger'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$guard_load_accessorial_write$;

CREATE TRIGGER "LoadAccessorial_guard_write"
  BEFORE INSERT OR UPDATE ON public."LoadAccessorial"
  FOR EACH ROW EXECUTE FUNCTION public.guard_load_accessorial_write();

-- The projection is the invoice-only component used by AR/payment consumers.
-- The GUC lets a second trigger reject every other direct writer.
CREATE OR REPLACE FUNCTION public.recompute_load_accessorial_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $recompute_load_accessorial_projection$
DECLARE
  v_total BIGINT;
  v_financials_id TEXT;
  v_order_id TEXT;
BEGIN
  SELECT f.id, target_load."orderId"
    INTO v_financials_id, v_order_id
  FROM public."Financials" f
  JOIN public."Load" financial_load
    ON financial_load."orgId" = f."orgId" AND financial_load.id = f."loadId"
  JOIN public."Load" target_load
    ON target_load."orgId" = NEW."orgId" AND target_load.id = NEW."loadId"
  WHERE f."orgId" = NEW."orgId"
    AND (
      f."loadId" = NEW."loadId"
      OR (
        target_load."orderId" IS NOT NULL
        AND financial_load."orderId" = target_load."orderId"
      )
    )
  ORDER BY (f."loadId" = NEW."loadId") DESC
  LIMIT 1;

  SELECT COALESCE(SUM(a."amountCents"), 0)
    INTO v_total
  FROM public."LoadAccessorial" a
  JOIN public."Load" accessorial_load
    ON accessorial_load."orgId" = a."orgId" AND accessorial_load.id = a."loadId"
  WHERE a."orgId" = NEW."orgId"
    AND (
      (v_order_id IS NULL AND a."loadId" = NEW."loadId")
      OR (v_order_id IS NOT NULL AND accessorial_load."orderId" = v_order_id)
    )
    AND a."voidedAt" IS NULL
    AND a."billable" = true
    AND a."brokerApproved" = true;

  IF v_total > 2147483647 THEN
    RAISE EXCEPTION 'Accessorial invoice total exceeds PostgreSQL integer capacity'
      USING ERRCODE = '22003';
  END IF;

  PERFORM set_config('app.accessorial_projection_write', 'on', true);
  UPDATE public."Financials"
    SET "invoiceAccessorialCents" = v_total::integer
  WHERE "orgId" = NEW."orgId" AND id = v_financials_id;
  UPDATE public."OrderFinancials"
    SET "invoiceAccessorialCents" = v_total::integer
  WHERE "orgId" = NEW."orgId" AND "orderId" = v_order_id;
  PERFORM set_config('app.accessorial_projection_write', 'off', true);

  RETURN NEW;
END
$recompute_load_accessorial_projection$;

CREATE OR REPLACE FUNCTION public.guard_financials_accessorial_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $guard_financials_accessorial_projection$
BEGIN
  IF current_setting('app.accessorial_projection_write'::text, true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Financials.invoiceAccessorialCents is derived from LoadAccessorial'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$guard_financials_accessorial_projection$;

CREATE TRIGGER "LoadAccessorial_recompute_projection"
  AFTER INSERT OR UPDATE ON public."LoadAccessorial"
  FOR EACH ROW EXECUTE FUNCTION public.recompute_load_accessorial_projection();

CREATE TRIGGER "Financials_accessorial_projection_guard"
  BEFORE UPDATE OF "invoiceAccessorialCents" ON public."Financials"
  FOR EACH ROW EXECUTE FUNCTION public.guard_financials_accessorial_projection();

CREATE TRIGGER "OrderFinancials_accessorial_projection_guard"
  BEFORE UPDATE OF "invoiceAccessorialCents" ON public."OrderFinancials"
  FOR EACH ROW EXECUTE FUNCTION public.guard_financials_accessorial_projection();

DO $runtime_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    GRANT SELECT, INSERT, UPDATE ON public."LoadAccessorial" TO rls_app;
    REVOKE DELETE ON public."LoadAccessorial" FROM rls_app;
  END IF;
END
$runtime_grants$;

COMMIT;
