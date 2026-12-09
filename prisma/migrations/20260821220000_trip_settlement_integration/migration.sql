-- Trip Operations Phase 11.2/11.3: settle direct loads and completed Trips in
-- one statement without allowing either source grain to be paid twice.
--
-- SettlementLine.tripId names a Trip earning; loadId and tripId are mutually
-- exclusive for earning lines. DriverExpense.tripId is context only at v1 and
-- deliberately does not create a reimbursement line. Every Trip reference is
-- a composite (orgId, id) tenant FK because PostgreSQL FK checks bypass RLS.
BEGIN;

ALTER TABLE public."SettlementLine"
  ADD COLUMN "tripId" TEXT;

ALTER TABLE public."SettlementLine"
  ADD CONSTRAINT "SettlementLine_trip_fkey"
  FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "SettlementLine_orgId_tripId_kind_idx"
  ON public."SettlementLine"("orgId", "tripId", "kind");

ALTER TABLE public."SettlementLine"
  ADD CONSTRAINT "SettlementLine_earning_source_shape_check" CHECK (
       ("kind" = 'load'
        -- Historical manual earning adjustments intentionally have no Load
        -- source. Preserve them without weakening the canonical load-pay grain;
        -- current application writes cannot create this legacy/manual shape.
        AND ("loadId" IS NOT NULL
          OR ("loadId" IS NULL AND "sourceType" IS NOT NULL
              AND "sourceType" = 'manual'))
        AND "tripId" IS NULL)
    OR ("kind" = 'trip' AND "loadId" IS NULL AND "tripId" IS NOT NULL
        AND "sourceType" IS NOT NULL AND "sourceType" = 'trip-pay'
        AND "sourceSnapshot" IS NOT NULL
        AND "proposedAmountCents" IS NOT NULL
        AND "proposedAmountCents" = "amountCents")
    OR ("kind" NOT IN ('load', 'trip') AND "tripId" IS NULL)
  );

ALTER TABLE public."SettlementLine"
  ADD CONSTRAINT "SettlementLine_trip_source_only_check"
  CHECK ("sourceType" <> 'trip-pay' OR "kind" = 'trip');

-- Trip pay uses the same immutable provenance envelope as every other line.
ALTER TABLE public."SettlementLine"
  DROP CONSTRAINT "SettlementLine_sourceType_check";
ALTER TABLE public."SettlementLine"
  ADD CONSTRAINT "SettlementLine_sourceType_check"
  CHECK ("sourceType" IS NULL OR "sourceType" IN
    ('load-pay', 'trip-pay', 'claim', 'cod', 'plan', 'recurring', 'manual'));

ALTER TABLE public."DriverExpense"
  ADD COLUMN "tripId" TEXT;

-- PostgreSQL 15+ column-list SET NULL clears only tripId. orgId remains the
-- required tenant key, preserving the expense while making a deleted Trip an
-- honest absent association instead of attempting to null the tenant itself.
ALTER TABLE public."DriverExpense"
  ADD CONSTRAINT "DriverExpense_trip_fkey"
  FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
  ON DELETE SET NULL ("tripId") ON UPDATE CASCADE;

CREATE INDEX "DriverExpense_orgId_tripId_idx"
  ON public."DriverExpense"("orgId", "tripId");

COMMIT;
