-- Trip Operations, PR 0-A: make "trip" a storable SettlementLine kind.
--
-- This migration is the DB half of the EARNING_KINDS refactor. The TS half
-- (src/lib/settlement-kinds.ts) declares that "load" and "trip" both ADD to
-- driver pay while every other kind SUBTRACTS.
--
-- WHY BOTH HALVES SHIP TOGETHER:
--   src/lib/validation.ts:37-42 states the house contract — a TS value set
--   MIRRORS the DB CHECK. Adding "trip" to SETTLEMENT_LINE_KINDS without
--   widening the constraint would make the type lie about what the column
--   accepts, which is exactly the drift that contract exists to prevent.
--   settlement-kinds.test.ts parses THIS FILE and fails if the two disagree.
--
-- WHY "trip" IS ALLOWED BEFORE ANY TRIP TABLE EXISTS:
--   Nothing writes a trip line yet. The point of landing the sign semantics
--   first is that they are correct BEFORE something can write one — the
--   alternative is discovering the bug from a driver who was paid the negative
--   of what they earned. `kind` is the sign discriminator: computePayable is
--   `earning ? sum + amountCents : sum - amountCents`, so a "trip" member added
--   later, without this refactor, lands on the SUBTRACT branch.
--
-- STILL OWED BY PHASE 11 (not this migration):
--   SettlementLine has no "tripId" column yet, so a kind='trip' row currently
--   has no way to name its trip. Phase 11 adds "tripId" together with the shape
--   constraint (kind='load' -> loadId present / tripId absent, kind='trip' ->
--   the reverse). Until then nothing constructs such a row.
--
-- Follows the existing precedent for widening this exact constraint:
-- 20260717000000_settlement_cod_claim_proposals/migration.sql:53-55 added
-- 'cod-collected' the same way (DROP then re-ADD, no data backfill needed
-- because the new member cannot appear in existing rows).
BEGIN;

ALTER TABLE "SettlementLine" DROP CONSTRAINT "SettlementLine_kind_check";
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_kind_check"
  CHECK ("kind" IN ('load', 'trip', 'deduction', 'advance', 'cod-collected'));

COMMIT;
