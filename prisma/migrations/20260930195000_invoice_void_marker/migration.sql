-- Additive only. No data backfill, monetary rewrite, RLS change or table drop.
ALTER TABLE "Financials" ADD COLUMN "invoiceVoidedAt" TIMESTAMP(3);

-- Absent means disabled. Activation is a separate owner-operated, monotonic step
-- AFTER compatible production promotion and old deployments/workers are drained.
CREATE FUNCTION public.invoice_void_writes_enabled() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM public."AppConfig"
  WHERE key = 'invoice-void:compatible-writes' AND value = 'enabled') $$;
REVOKE ALL ON FUNCTION public.invoice_void_writes_enabled() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    GRANT EXECUTE ON FUNCTION public.invoice_void_writes_enabled() TO rls_app;
  END IF;
END $$;

CREATE FUNCTION public.guard_invoice_void_config() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND OLD.key = 'invoice-void:compatible-writes')
    OR (TG_OP <> 'DELETE' AND NEW.key = 'invoice-void:compatible-writes') THEN
    IF COALESCE(current_setting('app.invoice_void_activate', TRUE), '') <> 'on'
      OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname = SESSION_USER AND (rolsuper OR rolbypassrls)) THEN
      RAISE EXCEPTION 'Invoice void cutover is operator-managed' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Invoice void cutover cannot be deleted' USING ERRCODE = '55000';
    END IF;
    IF NEW.key <> 'invoice-void:compatible-writes' OR NEW.value <> 'enabled'
      OR NEW."isSecret" IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Invoice void activation is forward-only' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AppConfig_invoice_void_cutover"
BEFORE INSERT OR UPDATE OR DELETE ON public."AppConfig"
FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_void_config();

CREATE FUNCTION public.guard_invoice_void_financials() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW."invoiceVoidedAt" IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND NEW."invoiceVoidedAt" IS DISTINCT FROM OLD."invoiceVoidedAt") THEN
    IF NOT public.invoice_void_writes_enabled()
      OR COALESCE(current_setting('app.invoice_void_write', TRUE), '') <> 'on' THEN
      RAISE EXCEPTION 'Invoice void transition requires the compatible activated writer' USING ERRCODE = '55000';
    END IF;
  END IF;
  -- After activation, old void routes and generic status edits cannot bypass the
  -- explicit marker/reason/audit path. Reissue clears the marker atomically.
  IF TG_OP = 'UPDATE' AND public.invoice_void_writes_enabled()
    AND NEW."invoiceVoidedAt" IS NULL
    AND ((OLD."invoiceNumber" IS NOT NULL AND NEW."invoiceNumber" IS NULL)
      OR (OLD."invoiceStatus" IN ('Invoiced', 'Sent', 'Overdue') AND NEW."invoiceStatus" = 'Pending')) THEN
    RAISE EXCEPTION 'Use the explicit invoice void action' USING ERRCODE = '55000';
  END IF;
  IF NEW."invoiceVoidedAt" IS NOT NULL AND
    (NEW."invoiceStatus" <> 'Pending' OR NEW."invoiceNumber" IS NOT NULL
      OR COALESCE(NEW."paidAmountCents", 0) <> 0 OR COALESCE(NEW."writeOffCents", 0) <> 0
      OR EXISTS (SELECT 1 FROM public."InvoicePayment" p
        WHERE p."orgId" = NEW."orgId" AND p."financialsId" = NEW.id
          AND p."voidedAt" IS NULL AND p.direction <> 'reversal')) THEN
    RAISE EXCEPTION 'A void cannot erase posted invoice activity or be reopened by an old writer' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Financials_invoice_void_seal"
BEFORE INSERT OR UPDATE ON public."Financials"
FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_void_financials();

CREATE FUNCTION public.guard_invoice_void_payment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_voided TIMESTAMP(3);
BEGIN
  -- Same lock as application posting/void: closes the old-writer race too.
  SELECT "invoiceVoidedAt" INTO v_voided FROM public."Financials"
    WHERE id = NEW."financialsId" AND "orgId" = NEW."orgId" FOR UPDATE;
  IF v_voided IS NOT NULL AND NEW.direction <> 'reversal' AND NEW."voidedAt" IS NULL THEN
    RAISE EXCEPTION 'Cannot post to a voided invoice' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "InvoicePayment_invoice_void_seal"
BEFORE INSERT OR UPDATE ON public."InvoicePayment"
FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_void_payment();
