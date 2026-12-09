-- PTI stop-ship remediation: bind every future inspection to the real fleet
-- assets and optional trip it covers. All columns are nullable at the DDL
-- layer so this additive migration preserves historical rows; submitPti is
-- the prospective NOT-NULL gate for truckId.
--
-- Composite tenant FKs are mandatory: PostgreSQL referential-integrity checks
-- bypass RLS, so a single-column FK could be satisfied by another tenant's
-- asset. Truck, Trailer and Trip already expose (orgId, id) unique keys.
BEGIN;

ALTER TABLE public."PtiInspection"
  ADD COLUMN "truckId" TEXT,
  ADD COLUMN "trailerId" TEXT,
  ADD COLUMN "tripId" TEXT,
  ADD COLUMN "truckLabelSnapshot" TEXT,
  ADD COLUMN "trailerLabelSnapshot" TEXT;

ALTER TABLE public."PtiDefect"
  ALTER COLUMN "severity" SET DEFAULT 'NeedsRepair';

ALTER TABLE public."PtiDefect"
  ADD CONSTRAINT "PtiDefect_severity_check"
    CHECK ("severity" IN ('Minor', 'NeedsRepair', 'OutOfService')),
  ADD CONSTRAINT "PtiDefect_status_check"
    CHECK ("status" IN ('Open', 'Repaired', 'DeferredSafe'));

ALTER TABLE public."PtiInspection"
  ADD CONSTRAINT "PtiInspection_truck_fkey"
  FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PtiInspection_trailer_fkey"
  FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PtiInspection_trip_fkey"
  FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Replace every legacy single-column PTI relation with a composite tenant
-- relation. Referential-integrity checks bypass RLS, so the old constraints
-- could accept a globally valid id owned by a different organization. The
-- unique indexes are the parent keys required by PostgreSQL for the new FKs.
CREATE UNIQUE INDEX "PtiChecklistTemplate_orgId_id_key"
  ON public."PtiChecklistTemplate"("orgId", "id");
CREATE UNIQUE INDEX "PtiInspection_orgId_id_key"
  ON public."PtiInspection"("orgId", "id");

ALTER TABLE public."PtiInspection"
  DROP CONSTRAINT "PtiInspection_driverId_fkey",
  DROP CONSTRAINT "PtiInspection_templateId_fkey";
ALTER TABLE public."PtiItemResult"
  DROP CONSTRAINT "PtiItemResult_inspectionId_fkey";
ALTER TABLE public."PtiPhoto"
  DROP CONSTRAINT "PtiPhoto_inspectionId_fkey";
ALTER TABLE public."PtiDefect"
  DROP CONSTRAINT "PtiDefect_inspectionId_fkey";

ALTER TABLE public."PtiInspection"
  ADD CONSTRAINT "PtiInspection_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId")
    REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PtiInspection_templateId_fkey"
    FOREIGN KEY ("orgId", "templateId")
    REFERENCES public."PtiChecklistTemplate"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."PtiItemResult"
  ADD CONSTRAINT "PtiItemResult_inspectionId_fkey"
    FOREIGN KEY ("orgId", "inspectionId")
    REFERENCES public."PtiInspection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE public."PtiPhoto"
  ADD CONSTRAINT "PtiPhoto_inspectionId_fkey"
    FOREIGN KEY ("orgId", "inspectionId")
    REFERENCES public."PtiInspection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE public."PtiDefect"
  ADD CONSTRAINT "PtiDefect_inspectionId_fkey"
    FOREIGN KEY ("orgId", "inspectionId")
    REFERENCES public."PtiInspection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "PtiInspection_orgId_templateId_idx"
  ON public."PtiInspection"("orgId", "templateId");

CREATE INDEX "PtiInspection_orgId_truckId_shiftDate_idx"
  ON public."PtiInspection"("orgId", "truckId", "shiftDate");
CREATE INDEX "PtiInspection_orgId_trailerId_shiftDate_idx"
  ON public."PtiInspection"("orgId", "trailerId", "shiftDate");
CREATE INDEX "PtiInspection_orgId_tripId_shiftDate_idx"
  ON public."PtiInspection"("orgId", "tripId", "shiftDate");

COMMIT;
