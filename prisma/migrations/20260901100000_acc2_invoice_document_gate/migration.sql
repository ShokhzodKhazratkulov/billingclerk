-- ACC-2: per-customer invoice-document requirements.
-- No new tenant table: Customer and OrgConfig already have FORCE RLS.

ALTER TABLE public."Customer"
  ADD COLUMN "requiredInvoiceDocs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE public."Customer"
  ADD CONSTRAINT "Customer_requiredInvoiceDocs_check"
  CHECK (
    "requiredInvoiceDocs" <@ ARRAY[
      'rate-con',
      'signed-bol',
      'pod',
      'inspection-complete'
    ]::TEXT[]
  );

-- This carrier deliberately ships the gate ON. Other tenants retain the empty
-- schema default; their behavior does not change without their own setting.
INSERT INTO public."OrgConfig" (id, "orgId", key, value, "isSecret", "updatedAt")
SELECT gen_random_uuid()::TEXT,
       'org_default',
       'invoice.defaultRequiredDocs',
       '["signed-bol"]',
       FALSE,
       now()
WHERE EXISTS (SELECT 1 FROM public."Organization" WHERE id = 'org_default')
ON CONFLICT ("orgId", key) DO NOTHING;

DO $$
DECLARE
  touched INTEGER;
BEGIN
  UPDATE public."Customer"
  SET "requiredInvoiceDocs" = ARRAY['signed-bol']::TEXT[]
  WHERE "orgId" = 'org_default'
    AND cardinality("requiredInvoiceDocs") = 0;

  GET DIAGNOSTICS touched = ROW_COUNT;
  RAISE NOTICE 'ACC-2 seeded signed-bol for % org_default customers', touched;
END $$;
