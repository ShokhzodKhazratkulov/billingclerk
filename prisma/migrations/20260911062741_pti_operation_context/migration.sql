-- Preserve the rig and policy owed at an operational event across reassignment.
ALTER TABLE "LoadWorkflow" ADD COLUMN "ptiOperationContext" JSONB;
ALTER TABLE "TripStop" ADD COLUMN "ptiOperationContext" JSONB;

-- An explicit office exception may resolve an operation whose rig was never assigned.
ALTER TABLE "PtiPolicyException" ALTER COLUMN "truckId" DROP NOT NULL;
CREATE INDEX "PtiPolicyException_orgId_truckId_idx" ON "PtiPolicyException"("orgId", "truckId");
CREATE INDEX "PtiPolicyException_orgId_trailerId_idx" ON "PtiPolicyException"("orgId", "trailerId");
