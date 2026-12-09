-- Run only after compatible production/worker promotion and old-writer drain.
-- This monotonic operator gate changes one AppConfig row; never financial history.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL app.invoice_void_activate = 'on';
LOCK TABLE public."Financials", public."InvoicePayment" IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public."AppConfig" (id, key, value, "isSecret", "updatedAt")
VALUES (gen_random_uuid()::text, 'invoice-void:compatible-writes', 'enabled', TRUE, now())
ON CONFLICT (key) DO UPDATE SET value = 'enabled', "updatedAt" = now();
COMMIT;
