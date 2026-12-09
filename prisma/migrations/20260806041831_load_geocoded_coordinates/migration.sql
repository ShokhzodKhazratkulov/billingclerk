-- Geocoded lane endpoints (MapLibre prerequisite).
--
-- Nullable Float columns: legacy rows predate the columns, and a place that
-- lib/geocode-load.ts refuses to geocode (bare city, no state token, no
-- verified match) stays null forever rather than storing a wrong-state point
-- — the same refuse-rather-than-guess contract lib/mileage already applies to
-- Load.distanceMiles/LaneDistance.
ALTER TABLE "Load" ADD COLUMN     "originLat" DOUBLE PRECISION,
ADD COLUMN     "originLng" DOUBLE PRECISION,
ADD COLUMN     "destLat" DOUBLE PRECISION,
ADD COLUMN     "destLng" DOUBLE PRECISION;
