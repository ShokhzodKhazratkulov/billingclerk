-- Equipment belongs to the driver profile, not to an individual Add/Edit Load
-- form. Load.truckId/trailerId remain immutable server-owned snapshots for
-- historical compatibility; current direct-load equipment resolves through
-- Driver. Trip equipment remains authoritative for trip loads.
--
-- Live pre-migration census (2026-08-12): 0 Truck rows, 0 Trailer rows, 0 Load
-- equipment assignments, 4 legacy Driver.truckNumber values. No asset rows are
-- fabricated from free text and no load row is rewritten.
BEGIN;

ALTER TABLE public."Driver" ADD COLUMN "truckId" TEXT;
ALTER TABLE public."Driver" ADD COLUMN "trailerId" TEXT;

ALTER TABLE public."Driver"
  ADD CONSTRAINT "Driver_truck_fkey"
  FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."Driver"
  ADD CONSTRAINT "Driver_trailer_fkey"
  FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "Driver_orgId_truckId_idx" ON public."Driver"("orgId", "truckId");
CREATE INDEX "Driver_orgId_trailerId_idx" ON public."Driver"("orgId", "trailerId");

-- A current asset cannot be assigned to two active drivers. Inactive drivers
-- retain their historical link while the same rig can move to a replacement.
CREATE UNIQUE INDEX "Driver_orgId_truckId_active_key"
  ON public."Driver"("orgId", "truckId")
  WHERE "truckId" IS NOT NULL AND "status" <> 'Inactive';
CREATE UNIQUE INDEX "Driver_orgId_trailerId_active_key"
  ON public."Driver"("orgId", "trailerId")
  WHERE "trailerId" IS NOT NULL AND "status" <> 'Inactive';

COMMIT;
