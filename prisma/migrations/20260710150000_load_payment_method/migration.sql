-- Load.paymentMethod — the COD/BILL payment-method rule (OWNER RULE, locked).
--   billing tracks BILLs only. "COD" = the driver collects cash at delivery and the
--   company collects from the driver OFF-system; a COD load must NEVER enter the
--   invoice/AR lifecycle (no due date, never Overdue, never dunned, excluded from AR
--   aging/reports). Settlements are UNAFFECTED by this value.

-- AlterTable: additive, NOT NULL with a DB default of 'BILL'. Every existing row
-- backfills to 'BILL' automatically (the default is applied to all pre-existing
-- rows at ADD COLUMN time), so the column is C-1-safe for the positive-predicate
-- exclusion queries (paymentMethod = 'BILL' / <> 'COD' — no NULLs to drop). No RLS
-- block needed: Load already carries the tenant_isolation policy from the baseline;
-- a NOT-NULL scalar column adds no coverage gap.
ALTER TABLE "Load" ADD COLUMN     "paymentMethod" TEXT NOT NULL DEFAULT 'BILL';

-- Data backfill (D-2026-0709-1 lesson: the data DML rides IN the migration so it can
-- never be squashed away). The COD loads are 100% derivable from the notes prefix:
-- prod carries 105 loads whose additionalNotes begins 'COD via…' (measured); every
-- other load is BILL (covered by the DB default above, so only the COD flip is
-- needed here). ILIKE = case-insensitive prefix match. Idempotent: re-running flips
-- the same already-COD rows to 'COD' again (a no-op). additionalNotes is nullable,
-- but ILIKE against NULL is NULL (not TRUE), so null-notes rows correctly stay BILL
-- — no C-1 NULL-drop hazard here.
UPDATE "Load" SET "paymentMethod" = 'COD' WHERE "additionalNotes" ILIKE 'COD via%';
