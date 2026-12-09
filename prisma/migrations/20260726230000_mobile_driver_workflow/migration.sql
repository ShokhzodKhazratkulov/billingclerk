-- Phase 4: explicit, tenant-scoped native driver workflow plus an idempotency
-- and device/location audit ledger. Load.status remains the coarse operational
-- state; LoadWorkflow enforces the ordered driver journey between those states.

CREATE TABLE "LoadWorkflow" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'Assigned',
    "acknowledgedAt" TIMESTAMP(3),
    "pickupArrivedAt" TIMESTAMP(3),
    "vinVerifiedAt" TIMESTAMP(3),
    "pickupInspectedAt" TIMESTAMP(3),
    "inTransitAt" TIMESTAMP(3),
    "deliveryArrivedAt" TIMESTAMP(3),
    "deliveryInspectedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoadWorkflow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LoadWorkflowCommand" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "stateBefore" TEXT NOT NULL,
    "stateAfter" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "deviceId" TEXT,
    "devicePlatform" TEXT,
    "appVersion" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "accuracy" DOUBLE PRECISION,
    "earningsCents" INTEGER,
    "inspectionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoadWorkflowCommand_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LoadWorkflow_loadId_key" ON "LoadWorkflow"("loadId");
CREATE UNIQUE INDEX "LoadWorkflow_orgId_id_key" ON "LoadWorkflow"("orgId", "id");
CREATE UNIQUE INDEX "LoadWorkflow_orgId_loadId_key" ON "LoadWorkflow"("orgId", "loadId");
CREATE INDEX "LoadWorkflow_orgId_driverId_state_idx" ON "LoadWorkflow"("orgId", "driverId", "state");
CREATE UNIQUE INDEX "LoadWorkflowCommand_orgId_requestId_key" ON "LoadWorkflowCommand"("orgId", "requestId");
CREATE INDEX "LoadWorkflowCommand_orgId_workflowId_createdAt_idx" ON "LoadWorkflowCommand"("orgId", "workflowId", "createdAt");
CREATE INDEX "LoadWorkflowCommand_orgId_loadId_createdAt_idx" ON "LoadWorkflowCommand"("orgId", "loadId", "createdAt");

ALTER TABLE "LoadWorkflow"
  ADD CONSTRAINT "LoadWorkflow_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoadWorkflow"
  ADD CONSTRAINT "LoadWorkflow_orgId_loadId_fkey"
  FOREIGN KEY ("orgId", "loadId") REFERENCES "Load"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoadWorkflow"
  ADD CONSTRAINT "LoadWorkflow_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LoadWorkflowCommand"
  ADD CONSTRAINT "LoadWorkflowCommand_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoadWorkflowCommand"
  ADD CONSTRAINT "LoadWorkflowCommand_orgId_workflowId_fkey"
  FOREIGN KEY ("orgId", "workflowId") REFERENCES "LoadWorkflow"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoadWorkflowCommand"
  ADD CONSTRAINT "LoadWorkflowCommand_orgId_loadId_fkey"
  FOREIGN KEY ("orgId", "loadId") REFERENCES "Load"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoadWorkflowCommand"
  ADD CONSTRAINT "LoadWorkflowCommand_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."LoadWorkflow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."LoadWorkflow" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."LoadWorkflow"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."LoadWorkflowCommand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."LoadWorkflowCommand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."LoadWorkflowCommand"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
