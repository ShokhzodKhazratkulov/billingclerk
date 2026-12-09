-- Generated with prisma migrate dev --create-only; scoped to retained VIN snapshots.
ALTER TABLE "ExternalInspectionAttestation" ADD COLUMN     "vehicleIdentities" JSONB;
