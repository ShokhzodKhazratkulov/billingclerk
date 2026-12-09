-- Raise the planning-candidate Mapbox id bound from 500 to 2048 characters.
--
-- Mapbox Search Box and Geocoding v6 ADDRESS ids are opaque `urn:mbxadr:…`
-- payloads that routinely exceed 500 characters, so the original CHECK could
-- reject a legal permanent street-address fact at INSERT/UPDATE time. This is a
-- pure widening at the DB level: every existing row already satisfies the wider
-- bound and no column type changes.
--
-- ROLLBACK IS NOT FREE, and the application is NOT forward/backward compatible
-- across it. An older application version re-mints a location receipt PER ROW
-- while listing the bench (`planning-candidate-read.ts`), and its receipt
-- payload schema still caps `mapboxId` at 500. One stored id longer than 500
-- therefore makes the ENTIRE candidate list fail with a 500 for that
-- organization — not just that row. A Vercel deployment rollback does not
-- revert migrations, so rolling the CODE back below this deploy has the same
-- effect as reverting this migration without cleaning data.
--
-- Precondition for rolling back code or narrowing this bound again — this must
-- return zero rows first:
--   SELECT id FROM public."TripPlanningCandidate"
--    WHERE length("pickupMapboxId") > 500 OR length("deliveryMapboxId") > 500;
-- Any rows returned must be removed (or their ids truncated, which breaks
-- provider round-trips) BEFORE the older readers are deployed.
BEGIN;

ALTER TABLE public."TripPlanningCandidate"
  DROP CONSTRAINT "TripPlanningCandidate_pickup_text_check",
  ADD CONSTRAINT "TripPlanningCandidate_pickup_text_check"
    CHECK (
      length("pickupMapboxId") BETWEEN 1 AND 2048 AND
      length("pickupName") BETWEEN 1 AND 200 AND
      ("pickupAddress" IS NULL OR length("pickupAddress") BETWEEN 1 AND 500) AND
      ("pickupCity" IS NULL OR length("pickupCity") BETWEEN 1 AND 200) AND
      ("pickupState" IS NULL OR length("pickupState") BETWEEN 1 AND 80) AND
      ("pickupPostalCode" IS NULL OR length("pickupPostalCode") BETWEEN 1 AND 40) AND
      ("pickupLocationType" IS NULL OR length("pickupLocationType") BETWEEN 1 AND 80)
    );

ALTER TABLE public."TripPlanningCandidate"
  DROP CONSTRAINT "TripPlanningCandidate_delivery_text_check",
  ADD CONSTRAINT "TripPlanningCandidate_delivery_text_check"
    CHECK (
      length("deliveryMapboxId") BETWEEN 1 AND 2048 AND
      length("deliveryName") BETWEEN 1 AND 200 AND
      ("deliveryAddress" IS NULL OR length("deliveryAddress") BETWEEN 1 AND 500) AND
      ("deliveryCity" IS NULL OR length("deliveryCity") BETWEEN 1 AND 200) AND
      ("deliveryState" IS NULL OR length("deliveryState") BETWEEN 1 AND 80) AND
      ("deliveryPostalCode" IS NULL OR length("deliveryPostalCode") BETWEEN 1 AND 40) AND
      ("deliveryLocationType" IS NULL OR length("deliveryLocationType") BETWEEN 1 AND 80)
    );

COMMIT;
