-- Generated via prisma migrate dev --create-only against disposable PG18.
-- Scoped to this feature; unrelated historical constraint/index drift omitted.
BEGIN;

-- AlterTable
ALTER TABLE "CodCollection" ADD COLUMN     "collectedAt" TIMESTAMP(3),
ADD COLUMN     "collectionDueCents" INTEGER,
ADD COLUMN     "collectionStage" TEXT NOT NULL DEFAULT 'Delivery',
ADD COLUMN     "paymentInstrument" TEXT,
ADD COLUMN     "paymentReference" TEXT,
ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "reviewedByUserId" TEXT;

ALTER TABLE "Document" ADD COLUMN "externalInspectionEvidence" JSONB;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "cargoInspectionProviderId" TEXT;

-- AlterTable
ALTER TABLE "Load" ADD COLUMN     "cargoInspectionPolicy" JSONB,
ADD COLUMN     "collectionAmountCents" INTEGER,
ADD COLUMN     "collectionInstrument" TEXT,
ADD COLUMN     "collectionPayer" TEXT;

-- AlterTable
ALTER TABLE "PtiInspection" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedById" TEXT,
ADD COLUMN     "clientSignedAt" TIMESTAMP(3),
ADD COLUMN     "locationAccuracy" DOUBLE PRECISION,
ADD COLUMN     "locationCapturedAt" TIMESTAMP(3),
ADD COLUMN     "locationStatus" TEXT,
ADD COLUMN     "occurrenceKey" TEXT,
ADD COLUMN     "policySnapshot" JSONB,
ADD COLUMN     "policyTimeZone" TEXT,
ADD COLUMN     "reportPurpose" TEXT;

-- CreateTable
CREATE TABLE "ExternalInspectionAttestation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "response" TEXT NOT NULL,
    "reason" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "location" JSONB,
    "vehicleIds" JSONB NOT NULL,
    CONSTRAINT "ExternalInspectionAttestation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PtiPolicyException" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "truckId" TEXT NOT NULL,
    "trailerId" TEXT,
    "occurrenceKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "authorizedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PtiPolicyException_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExternalInspectionAttestation_orgId_loadId_receivedAt_idx" ON "ExternalInspectionAttestation"("orgId", "loadId", "receivedAt");

-- CreateIndex
CREATE INDEX "ExternalInspectionAttestation_orgId_driverId_receivedAt_idx" ON "ExternalInspectionAttestation"("orgId", "driverId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalInspectionAttestation_orgId_requestId_key" ON "ExternalInspectionAttestation"("orgId", "requestId");

-- CreateIndex
CREATE INDEX "PtiPolicyException_orgId_driverId_createdAt_idx" ON "PtiPolicyException"("orgId", "driverId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PtiPolicyException_orgId_occurrenceKey_key" ON "PtiPolicyException"("orgId", "occurrenceKey");

-- AddForeignKey
ALTER TABLE "ExternalInspectionAttestation" ADD CONSTRAINT "ExternalInspectionAttestation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalInspectionAttestation" ADD CONSTRAINT "ExternalInspectionAttestation_orgId_loadId_fkey" FOREIGN KEY ("orgId", "loadId") REFERENCES "Load"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalInspectionAttestation" ADD CONSTRAINT "ExternalInspectionAttestation_orgId_driverId_fkey" FOREIGN KEY ("orgId", "driverId") REFERENCES "Driver"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PtiPolicyException" ADD CONSTRAINT "PtiPolicyException_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PtiPolicyException" ADD CONSTRAINT "PtiPolicyException_orgId_driverId_fkey" FOREIGN KEY ("orgId", "driverId") REFERENCES "Driver"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PtiPolicyException" ADD CONSTRAINT "PtiPolicyException_orgId_truckId_fkey" FOREIGN KEY ("orgId", "truckId") REFERENCES "Truck"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PtiPolicyException" ADD CONSTRAINT "PtiPolicyException_orgId_trailerId_fkey" FOREIGN KEY ("orgId", "trailerId") REFERENCES "Trailer"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Archive preserves completion. Void alone releases the scheduled occurrence.
-- Historical rows have NULL keys and retain all original signed evidence.
CREATE UNIQUE INDEX "PtiInspection_active_occurrence_key"
 ON "PtiInspection" ("orgId", "occurrenceKey")
 WHERE "occurrenceKey" IS NOT NULL AND "status" <> 'Voided';

ALTER TABLE "Load" ADD CONSTRAINT "Load_collection_amount_nonnegative"
 CHECK ("collectionAmountCents" IS NULL OR "collectionAmountCents" >= 0);
ALTER TABLE "CodCollection"
 ADD CONSTRAINT "CodCollection_collection_stage_check" CHECK ("collectionStage" IN ('Pickup','Delivery')),
 ADD CONSTRAINT "CodCollection_collection_due_nonnegative" CHECK ("collectionDueCents" IS NULL OR "collectionDueCents" >= 0);
ALTER TABLE "PtiInspection"
 ADD CONSTRAINT "PtiInspection_location_accuracy_nonnegative" CHECK ("locationAccuracy" IS NULL OR "locationAccuracy" >= 0);
ALTER TABLE "ExternalInspectionAttestation"
 ADD CONSTRAINT "ExternalInspectionAttestation_response_check" CHECK ("response" IN ('submitted','not_yet','could_not')),
 ADD CONSTRAINT "ExternalInspectionAttestation_reason_check" CHECK ("response" <> 'could_not' OR ("reason" IS NOT NULL AND length(trim("reason")) > 0)),
 ADD CONSTRAINT "ExternalInspectionAttestation_vehicle_scope_check" CHECK (jsonb_typeof("vehicleIds") = 'array');
ALTER TABLE "PtiPolicyException" ADD CONSTRAINT "PtiPolicyException_reason_check" CHECK (length(trim("reason")) > 0);

ALTER TABLE "ExternalInspectionAttestation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExternalInspectionAttestation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ExternalInspectionAttestation"
 USING ("orgId" = current_setting('app.current_org', true))
 WITH CHECK ("orgId" = current_setting('app.current_org', true));
ALTER TABLE "PtiPolicyException" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PtiPolicyException" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PtiPolicyException"
 USING ("orgId" = current_setting('app.current_org', true))
 WITH CHECK ("orgId" = current_setting('app.current_org', true));

DO $acl$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
  GRANT SELECT, INSERT ON "ExternalInspectionAttestation", "PtiPolicyException" TO rls_app;
  REVOKE UPDATE, DELETE, TRUNCATE ON "ExternalInspectionAttestation", "PtiPolicyException" FROM rls_app;
 END IF;
END
$acl$;
COMMIT;
