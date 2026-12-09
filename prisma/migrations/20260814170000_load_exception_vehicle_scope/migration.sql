-- Vehicle-scoped operational exceptions, and the office authorization that
-- lets a stop finish without a vehicle that is not there.
--
-- Before this, a multi-vehicle load with one physically absent car could not be
-- completed by anyone. The driver could not satisfy the inspection gate (there
-- is no car to photograph), and dispatch could not remove the car from the load
-- either: `hasProtectedEvidence` in p6/vehicle-writer.ts refuses every removal
-- once the load carries a single LoadInspection, which it does as soon as the
-- driver inspects any of the other cars. The only remaining exit was a manual
-- database edit.
--
-- All five columns are nullable and no row is rewritten, so every existing
-- load-level exception keeps its exact meaning: vehicleId IS NULL means "about
-- the load", code IS NULL means "the free-text category/severity report".
--
-- vehicleId carries NO foreign key on purpose. vehicle-writer hard-deletes
-- removed Vehicle rows; a RESTRICT would turn a legitimate manifest correction
-- into a raw database error and a CASCADE would delete the incident record that
-- prompted it. Readers join by id and find nothing when the vehicle is gone.
BEGIN;

ALTER TABLE public."LoadException" ADD COLUMN "vehicleId" TEXT;
ALTER TABLE public."LoadException" ADD COLUMN "code" TEXT;
ALTER TABLE public."LoadException" ADD COLUMN "waivedAt" TIMESTAMP(3);
ALTER TABLE public."LoadException" ADD COLUMN "waivedByUserId" TEXT;
ALTER TABLE public."LoadException" ADD COLUMN "waiveReason" TEXT;

-- WHICH CAR, not just which row. A Vehicle row is mutable: the load review form
-- updates rawVin/vehicleInfo IN PLACE while the id stays the same
-- (p6/vehicle-writer.ts). Without an identity snapshot, correcting a manifest
-- after a release would silently transfer that release to whatever car the row
-- now describes — a custody exemption nobody authorized for that vehicle. The
-- gate compares these against the live row and simply stops honouring the
-- waiver when they diverge, which fails closed: the load blocks and dispatch
-- decides again.
ALTER TABLE public."LoadException" ADD COLUMN "vehicleVin" TEXT;
ALTER TABLE public."LoadException" ADD COLUMN "vehicleLabel" TEXT;

-- A waiver is an audited authorization: it cannot exist without the actor who
-- gave it, the reason they gave, or the vehicle it releases. Enforced in the
-- database so no future write path can record half of one.
ALTER TABLE public."LoadException"
  ADD CONSTRAINT "LoadException_waiver_complete_check"
  CHECK (
    "waivedAt" IS NULL
    OR ("waivedByUserId" IS NOT NULL AND "waiveReason" IS NOT NULL AND "vehicleId" IS NOT NULL)
  );

-- The evidence gate asks one question per load: which of my assigned vehicles
-- are waived. Declared plain rather than partial so it matches the Prisma
-- @@index exactly and `migrate diff` reports no drift.
CREATE INDEX "LoadException_orgId_loadId_vehicleId_idx"
  ON public."LoadException"("orgId", "loadId", "vehicleId");

COMMIT;
