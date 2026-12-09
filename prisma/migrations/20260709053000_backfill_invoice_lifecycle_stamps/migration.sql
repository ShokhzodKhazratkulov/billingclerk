-- Re-ship the P-DASH.0 invoicedAt/sentAt backfill (originally migration
-- 20260630010000, PR #33). That migration's data UPDATEs were folded into
-- 0_squashed_baseline by the #78 squash — the baseline kept the column DDL but
-- dropped the UPDATEs, and it was marked applied (never executed) against the
-- current prod database on 2026-07-02. Live measurement 2026-07-09: 0/1,273
-- rows carry either stamp, so Billing-Lag/DSO compute over nothing.
--
-- Semantics identical to #33. Idempotent: both UPDATEs match only NULL stamps,
-- so a re-run (or rows stamped by the handler between authoring and deploy)
-- no-op. Derivation: invoicedAt = dueDate − termsDays, where termsDays is
-- parsed from the load's free-text paymentTerms ("Net 30" → 30, "Quick Pay" →
-- 2, "COD"/"due on" → 0, unparseable/absent → 30).

UPDATE "Financials" f
SET "invoicedAt" = f."dueDate" - (
  (
    CASE
      WHEN (l."paymentTerms" ~ '\d+')
        THEN (substring(l."paymentTerms" FROM '\d+'))::int
      WHEN (lower(coalesce(l."paymentTerms", '')) LIKE '%quick%')
        THEN 2
      WHEN (lower(coalesce(l."paymentTerms", '')) LIKE '%cod%'
            OR lower(coalesce(l."paymentTerms", '')) LIKE '%due on%')
        THEN 0
      ELSE 30
    END
  ) * INTERVAL '1 day'
)
FROM "Load" l
WHERE f."loadId" = l."id"
  AND f."invoicedAt" IS NULL
  AND f."dueDate" IS NOT NULL
  AND f."invoiceStatus" IN ('Invoiced', 'Sent', 'Overdue', 'Paid');

-- Backfill sentAt for rows already in a Sent/Overdue state (best-effort: equal
-- to invoicedAt — no separate historical send timestamp exists). Paid rows are
-- left null: they may have been paid without a discrete "Sent" step, and a true
-- sentAt only matters going forward.
UPDATE "Financials" f
SET "sentAt" = f."invoicedAt"
WHERE f."sentAt" IS NULL
  AND f."invoicedAt" IS NOT NULL
  AND f."invoiceStatus" IN ('Sent', 'Overdue');
