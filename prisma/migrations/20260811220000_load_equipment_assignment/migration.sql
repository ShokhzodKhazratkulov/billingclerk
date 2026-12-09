-- Trip Operations, PR 1.3: direct-load equipment assignment.
--
-- Two nullable columns on Load -- "truckId" and "trailerId" -- with COMPOSITE
-- tenant foreign keys. Purely additive: both columns are nullable with no
-- default and no backfill, so every existing row is untouched and the migration
-- cannot fail on live data (1,526 loads measured 2026-08-11).
--
-- ---------------------------------------------------------------------------
-- WHY COMPOSITE, AGAIN
-- ---------------------------------------------------------------------------
-- PostgreSQL referential-integrity checks ALWAYS run with row security
-- disabled. A single-column FK from Load to Truck is satisfiable ACROSS
-- TENANTS: the write succeeds, RLS hides the parent on read, and the load
-- displays with no equipment while quietly holding another org's truck id.
-- Carrying "orgId" as the leading FK column makes same-tenant membership
-- structural rather than validated. Truck_orgId_id_key and Trailer_orgId_id_key
-- were added by 20260811160000_fleet_assets_foundation for exactly this.
--
-- ON DELETE RESTRICT, matching the Trip.truckId / Trip.trailerId shape from
-- 20260811210000_trip_spine. Trucks and trailers retire via the "archivedAt"
-- tombstone and are never hard-deleted, so RESTRICT never fires in normal
-- operation -- it exists to make an accidental hard delete loud instead of
-- silently blanking equipment off historical loads. SET NULL would erase the
-- record of which truck actually ran a delivered, invoiced load.
--
-- ---------------------------------------------------------------------------
-- NO BACKFILL, DELIBERATELY
-- ---------------------------------------------------------------------------
-- The census measured 4 distinct truck numbers as free text on Driver and ZERO
-- trailers anywhere in production. "Suggest equipment from the legacy Driver
-- fields" would fabricate asset rows that nobody entered and that no dispatcher
-- could verify, and every downstream capacity and compliance rule would then
-- treat invented equipment as real. Assignment starts empty and is populated by
-- a human through the PR 1.2 selector.
--
-- Load already carries RLS (ENABLE + FORCE + tenant_isolation); adding columns
-- does not change that, and rls-coverage.test.ts continues to cover the table.
--
-- DEPLOY ORDER: sorts after 20260811210000_trip_spine. Re-check this folder's
-- timestamp against origin/main immediately before merge.
BEGIN;

ALTER TABLE public."Load" ADD COLUMN "truckId" TEXT;
ALTER TABLE public."Load" ADD COLUMN "trailerId" TEXT;

ALTER TABLE public."Load"
  ADD CONSTRAINT "Load_truck_fkey"
  FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."Load"
  ADD CONSTRAINT "Load_trailer_fkey"
  FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- "which loads used truck N" is the utilization question these columns exist to
-- answer; without the index it scans Load.
CREATE INDEX "Load_orgId_truckId_idx" ON public."Load"("orgId", "truckId");
CREATE INDEX "Load_orgId_trailerId_idx" ON public."Load"("orgId", "trailerId");

COMMIT;
