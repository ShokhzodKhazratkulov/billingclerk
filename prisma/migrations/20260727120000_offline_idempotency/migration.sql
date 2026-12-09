-- Phase 5: stable client mutation identities let an interrupted native outbox
-- replay server-accepted evidence and signatures without creating duplicates.
-- Nullable columns preserve legacy and public-web capture behavior.

ALTER TABLE "LoadInspection"
  ADD COLUMN "pickupClientMutationId" TEXT,
  ADD COLUMN "deliveryClientMutationId" TEXT;

ALTER TABLE "InspectionPhoto"
  ADD COLUMN "clientMutationId" TEXT;

ALTER TABLE "InspectionDamage"
  ADD COLUMN "clientMutationId" TEXT;

CREATE UNIQUE INDEX "LoadInspection_orgId_pickupClientMutationId_key"
  ON "LoadInspection"("orgId", "pickupClientMutationId")
  WHERE "pickupClientMutationId" IS NOT NULL;

CREATE UNIQUE INDEX "LoadInspection_orgId_deliveryClientMutationId_key"
  ON "LoadInspection"("orgId", "deliveryClientMutationId")
  WHERE "deliveryClientMutationId" IS NOT NULL;

CREATE UNIQUE INDEX "InspectionPhoto_clientMutationId_key"
  ON "InspectionPhoto"("orgId", "inspectionId", "phase", "clientMutationId")
  WHERE "clientMutationId" IS NOT NULL;

CREATE UNIQUE INDEX "InspectionDamage_clientMutationId_key"
  ON "InspectionDamage"("orgId", "inspectionId", "phase", "clientMutationId")
  WHERE "clientMutationId" IS NOT NULL;
