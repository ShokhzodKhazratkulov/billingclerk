-- Consolidated dunning cap fix (FIX B): group the N fan-out DunningEvent rows of
-- ONE broker email under a shared sendId so the auto-send caps count EMAILS, not
-- covered invoices (a 5-invoice statement is 1 email, 1 cap unit).
-- Additive + backfill-free: legacy per-invoice rows stay NULL — under the old
-- grain each row WAS its own email, so cap counting uses COALESCE(sendId, id)
-- as the email unit and a NULL row correctly counts as one email.
ALTER TABLE "DunningEvent" ADD COLUMN "sendId" TEXT;
