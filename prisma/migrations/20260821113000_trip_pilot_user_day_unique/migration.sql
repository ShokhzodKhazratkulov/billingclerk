-- Count pilot adoption as authenticated user-days, not browser sessions.
--
-- TripPilotEvent.createdAt is a PostgreSQL timestamp without time zone and the
-- application/database operate in UTC, so this immutable date expression is
-- the UTC product-telemetry day. createMany(skipDuplicates) then makes retries,
-- refreshes, and additional sessions converge on one row per surface/user/day.
BEGIN;

CREATE UNIQUE INDEX "TripPilotEvent_orgId_userId_surface_day_key"
  ON public."TripPilotEvent" (
    "orgId",
    "userId",
    "surface",
    ("createdAt"::date)
  );

COMMIT;
