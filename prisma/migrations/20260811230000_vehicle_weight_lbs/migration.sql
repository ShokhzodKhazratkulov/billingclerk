-- Trip Operations, plan item P-3: structured vehicle weight.
--
-- One nullable column plus a CHECK. Purely additive, cannot fail on live data.
--
-- ---------------------------------------------------------------------------
-- THE PLAN SAID "PARSE AND BACKFILL". MEASUREMENT SAYS THERE IS NOTHING THERE.
-- ---------------------------------------------------------------------------
-- P-3 was specified as `vehicleWeightLbs Int?` PLUS a parse-and-backfill from
-- the existing free-text `vehicleWeight String?` column, PLUS an unparsed-rows
-- report. Measured against production on 2026-08-11:
--
--   SELECT count(*)                                             AS total,
--          count("vehicleWeight")                               AS non_null,
--          count(*) FILTER (WHERE "vehicleWeight" ~ '[0-9]')    AS has_a_digit
--   FROM "Vehicle";
--   --  total | non_null | has_a_digit
--   --   1549 |       17 |           0
--
-- All 17 non-null values have length 0 -- they are empty strings. NOT ONE ROW
-- IN PRODUCTION CONTAINS A DIGIT. The column has never held a weight.
--
-- So there is no backfill here, and no parser. Shipping a string-to-pounds
-- parser, an unparsed-rows report and a test suite for ZERO rows of input would
-- be dark code by the same standard that deferred the offline outbox and the
-- /fleet CRUD workspace. If real free-text weights ever appear, write the parser
-- then, against actual examples, instead of guessing their shape now.
--
-- The legacy `vehicleWeight String?` column is LEFT IN PLACE rather than
-- dropped: it costs nothing at 17 empty strings, and dropping a column is the
-- one migration shape that cannot be rolled back by re-running a later one.
--
-- CONSEQUENCE, STATED SO IT IS NOT DISCOVERED LATER: weight-based capacity in
-- section 8.4 is now blocked on OWNER DATA ENTRY, exactly like P-1's
-- `Trailer.nominalVehicleCapacity`. The capacity gate therefore has TWO
-- independent owner blockers, not one, and section 7's "skip when absent -- do
-- not vacuously pass and do not unconditionally block" ruling governs both.
--
-- ---------------------------------------------------------------------------
-- Pounds, INTEGER, and named with the unit. Every money column in this schema
-- ends in `Cents`; this one ends in `Lbs` for the same reason -- a bare
-- `vehicleWeight Int` invites the next reader to guess kilograms.
--
-- Vehicle already carries RLS (ENABLE + FORCE + tenant_isolation). Adding a
-- column does not change that.
--
-- DEPLOY ORDER: sorts after 20260811220000_load_equipment_assignment.
BEGIN;

ALTER TABLE public."Vehicle" ADD COLUMN "vehicleWeightLbs" INTEGER;

-- A zero or negative weight is never a real measurement; it is a failed parse
-- or a bad form submit. Rejecting it at the column keeps `?? 0` from turning
-- into "this car weighs nothing" inside a capacity calculation. The upper bound
-- is a sanity rail, not a spec: a Class 8 tractor is ~25,000 lb and the heaviest
-- thing this carrier moves is a passenger vehicle, so 100,000 lb catches a
-- transposed digit or a grams/pounds mix-up without ever refusing real cargo.
ALTER TABLE public."Vehicle"
  ADD CONSTRAINT "Vehicle_vehicleWeightLbs_check"
  CHECK ("vehicleWeightLbs" IS NULL
     OR ("vehicleWeightLbs" > 0 AND "vehicleWeightLbs" <= 100000));

COMMIT;
