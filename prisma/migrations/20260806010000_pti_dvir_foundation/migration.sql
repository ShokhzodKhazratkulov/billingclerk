-- PTI / DVIR server foundation (port of the owner's CoDriver checklist
-- product onto this stack, upgraded to item-level Pass/Fail/NA tracking).
-- Five tenant tables: PtiChecklistTemplate, PtiInspection, PtiItemResult,
-- PtiPhoto, PtiDefect. RLS block mirrors 20260726230000_mobile_driver_workflow
-- (ENABLE + FORCE + tenant_isolation, no explicit GRANT needed — ALTER
-- DEFAULT PRIVILEGES already covers rls_app on new owner-created tables,
-- verified live against Neon by the eBOL/offline-idempotency precedents).

CREATE TABLE "PtiChecklistTemplate" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "equipmentType" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sections" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT,

    CONSTRAINT "PtiChecklistTemplate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PtiInspection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "equipmentLabel" TEXT,
    "type" TEXT NOT NULL,
    "shiftDate" TIMESTAMP(3) NOT NULL,
    "odometer" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL,
    "durationSec" INTEGER NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hasDefects" BOOLEAN NOT NULL,
    "safeToOperate" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Completed',
    "signatureKey" TEXT,
    "signedAt" TIMESTAMP(3),
    "signedLat" DOUBLE PRECISION,
    "signedLng" DOUBLE PRECISION,
    "signedIp" TEXT,
    "signedUserAgent" TEXT,
    "clientMutationId" TEXT NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PtiInspection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PtiItemResult" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "PtiItemResult_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PtiPhoto" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "sectionKey" TEXT,
    "itemKey" TEXT,
    "fileKey" TEXT NOT NULL,
    "clientMutationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PtiPhoto_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PtiDefect" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'Minor',
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'Open',
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "resolutionNote" TEXT,

    CONSTRAINT "PtiDefect_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PtiChecklistTemplate_orgId_equipmentType_version_key" ON "PtiChecklistTemplate"("orgId", "equipmentType", "version");

CREATE UNIQUE INDEX "PtiInspection_orgId_clientMutationId_key" ON "PtiInspection"("orgId", "clientMutationId");
CREATE INDEX "PtiInspection_orgId_driverId_shiftDate_idx" ON "PtiInspection"("orgId", "driverId", "shiftDate");
CREATE INDEX "PtiInspection_orgId_shiftDate_idx" ON "PtiInspection"("orgId", "shiftDate");

CREATE UNIQUE INDEX "PtiItemResult_orgId_inspectionId_sectionKey_itemKey_key" ON "PtiItemResult"("orgId", "inspectionId", "sectionKey", "itemKey");

CREATE INDEX "PtiPhoto_orgId_inspectionId_idx" ON "PtiPhoto"("orgId", "inspectionId");

CREATE INDEX "PtiDefect_orgId_status_idx" ON "PtiDefect"("orgId", "status");
CREATE INDEX "PtiDefect_orgId_inspectionId_idx" ON "PtiDefect"("orgId", "inspectionId");

ALTER TABLE "PtiChecklistTemplate"
  ADD CONSTRAINT "PtiChecklistTemplate_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PtiInspection"
  ADD CONSTRAINT "PtiInspection_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PtiInspection"
  ADD CONSTRAINT "PtiInspection_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PtiInspection"
  ADD CONSTRAINT "PtiInspection_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "PtiChecklistTemplate"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PtiItemResult"
  ADD CONSTRAINT "PtiItemResult_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PtiItemResult"
  ADD CONSTRAINT "PtiItemResult_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "PtiInspection"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PtiPhoto"
  ADD CONSTRAINT "PtiPhoto_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PtiPhoto"
  ADD CONSTRAINT "PtiPhoto_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "PtiInspection"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PtiDefect"
  ADD CONSTRAINT "PtiDefect_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PtiDefect"
  ADD CONSTRAINT "PtiDefect_inspectionId_fkey"
  FOREIGN KEY ("inspectionId") REFERENCES "PtiInspection"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."PtiChecklistTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiChecklistTemplate" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiChecklistTemplate"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."PtiInspection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiInspection" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiInspection"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."PtiItemResult" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiItemResult" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiItemResult"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."PtiPhoto" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiPhoto" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiPhoto"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."PtiDefect" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiDefect" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiDefect"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- PtiPhoto uniqueness on clientMutationId is PARTIAL — only among rows that
-- carry one. Prisma cannot express a WHERE clause, so the Prisma-managed
-- @@unique is demoted to a plain @@index (PtiPhoto_orgId_inspectionId_idx
-- above) and this is hand-written, exactly mirroring
-- 20260727120000_offline_idempotency's InspectionPhoto/InspectionDamage
-- pattern (same rationale: a legacy/office-side write with no
-- clientMutationId must remain unconstrained by this key; a native outbox
-- replay with one must not double-insert).
CREATE UNIQUE INDEX "PtiPhoto_orgId_inspectionId_clientMutationId_key"
  ON "PtiPhoto"("orgId", "inspectionId", "clientMutationId")
  WHERE "clientMutationId" IS NOT NULL;
