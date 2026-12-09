-- Optional driver-reported pickup/delivery experience. This is deliberately a
-- separate operational signal, not part of inspection/workflow completion.

CREATE TABLE "StopExperienceFeedback" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "notes" TEXT,
    "clientMutationId" TEXT NOT NULL,
    "locationLabel" TEXT NOT NULL,
    "counterpartyName" TEXT,
    "counterpartyRole" TEXT NOT NULL,
    "signatureLat" DOUBLE PRECISION,
    "signatureLng" DOUBLE PRECISION,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StopExperienceFeedback_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StopExperienceFeedback_orgId_clientMutationId_key"
  ON "StopExperienceFeedback"("orgId", "clientMutationId");

CREATE UNIQUE INDEX "StopExperienceFeedback_orgId_inspectionId_phase_driverId_key"
  ON "StopExperienceFeedback"("orgId", "inspectionId", "phase", "driverId");

CREATE INDEX "StopExperienceFeedback_orgId_loadId_phase_idx"
  ON "StopExperienceFeedback"("orgId", "loadId", "phase");

CREATE INDEX "StopExperienceFeedback_orgId_driverId_submittedAt_idx"
  ON "StopExperienceFeedback"("orgId", "driverId", "submittedAt");

ALTER TABLE "StopExperienceFeedback"
  ADD CONSTRAINT "StopExperienceFeedback_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "StopExperienceFeedback"
  ADD CONSTRAINT "StopExperienceFeedback_loadId_fkey"
  FOREIGN KEY ("loadId") REFERENCES "Load"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StopExperienceFeedback"
  ADD CONSTRAINT "StopExperienceFeedback_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "LoadInspection"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StopExperienceFeedback"
  ADD CONSTRAINT "StopExperienceFeedback_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StopExperienceFeedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "StopExperienceFeedback" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "StopExperienceFeedback"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));
