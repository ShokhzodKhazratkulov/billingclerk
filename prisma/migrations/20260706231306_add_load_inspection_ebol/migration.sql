-- CreateTable
CREATE TABLE "LoadInspection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Draft',
    "pickupOdometer" INTEGER,
    "pickupConditions" TEXT,
    "pickupComments" TEXT,
    "consignorName" TEXT,
    "consignorPhone" TEXT,
    "consignorSignatureKey" TEXT,
    "pickupDriverSignatureKey" TEXT,
    "pickupLat" DOUBLE PRECISION,
    "pickupLng" DOUBLE PRECISION,
    "pickupSignedAt" TIMESTAMP(3),
    "pickupSignedIp" TEXT,
    "pickupSignedUserAgent" TEXT,
    "deliveryOdometer" INTEGER,
    "deliveryConditions" TEXT,
    "consigneeException" TEXT,
    "consigneeName" TEXT,
    "consigneePhone" TEXT,
    "consigneeSignatureKey" TEXT,
    "keysCount" INTEGER,
    "remotesCount" INTEGER,
    "headrestsCount" INTEGER,
    "deliveryLat" DOUBLE PRECISION,
    "deliveryLng" DOUBLE PRECISION,
    "deliverySignedAt" TIMESTAMP(3),
    "deliverySignedIp" TEXT,
    "deliverySignedUserAgent" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoadInspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionPhoto" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "filename" TEXT,
    "caption" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InspectionPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionDamage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "area" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InspectionDamage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionToken" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InspectionToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LoadInspection_orgId_loadId_idx" ON "LoadInspection"("orgId", "loadId");

-- CreateIndex
CREATE INDEX "InspectionPhoto_orgId_inspectionId_idx" ON "InspectionPhoto"("orgId", "inspectionId");

-- CreateIndex
CREATE INDEX "InspectionDamage_orgId_inspectionId_idx" ON "InspectionDamage"("orgId", "inspectionId");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionToken_token_key" ON "InspectionToken"("token");

-- CreateIndex
CREATE INDEX "InspectionToken_inspectionId_idx" ON "InspectionToken"("inspectionId");

-- AddForeignKey
ALTER TABLE "LoadInspection" ADD CONSTRAINT "LoadInspection_loadId_fkey" FOREIGN KEY ("loadId") REFERENCES "Load"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoadInspection" ADD CONSTRAINT "LoadInspection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionPhoto" ADD CONSTRAINT "InspectionPhoto_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "LoadInspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionPhoto" ADD CONSTRAINT "InspectionPhoto_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionDamage" ADD CONSTRAINT "InspectionDamage_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "LoadInspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionDamage" ADD CONSTRAINT "InspectionDamage_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionToken" ADD CONSTRAINT "InspectionToken_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "LoadInspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionToken" ADD CONSTRAINT "InspectionToken_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- eBOL v1: RLS on the three tenant tables — ENABLE + FORCE + tenant_isolation,
-- house shape (rls-coverage asserts FORCE; rls-behavior proves filtering via
-- rls_app; clone of 20260702215649_driver_profile_documents).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already
-- grants rls_app DML on new owner-created tables (verified live against Neon —
-- same as DriverDocument), and an explicit GRANT would break `prisma migrate
-- dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."LoadInspection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."LoadInspection" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."LoadInspection"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InspectionPhoto" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InspectionPhoto" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InspectionPhoto"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."InspectionDamage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InspectionDamage" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InspectionDamage"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- InspectionToken is DELIBERATELY NOT RLS-governed (BOOTSTRAP-EXEMPT — it is
-- listed in rls-coverage.test.ts's BOOTSTRAP_EXEMPT with this same rationale):
-- the public /inspect flow resolves the link BY TOKEN BEFORE any org is known,
-- so the app.current_org GUC cannot be set for that first lookup — the same
-- pre-GUC chicken-and-egg as Invitation and TelegramUser (see
-- src/lib/telegram/org-context.ts). Security = 32-byte crypto-random entropy
-- on the token's UNIQUE lookup key; after resolution every tenant read/write
-- runs inside withOrg(orgId) against the RLS-governed tables above.
-- No explicit GRANT to rls_app here either: the DB's ALTER DEFAULT PRIVILEGES
-- already grants rls_app DML on new owner-created tables (verified live
-- against Neon — same as DriverDocument), and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.

-- ONE ACTIVE inspection per load. Prisma @@unique cannot express a WHERE
-- clause, so this partial unique is hand-written (settlement-void precedent:
-- 20260705000000_settlement_partial_unique_void). status is NOT NULL
-- (@default("Draft")) so the predicate has no NULL-leak; a Voided tombstone
-- can coexist with a fresh inspection for the same load (void → reissue).
CREATE UNIQUE INDEX "LoadInspection_active_load_key"
  ON public."LoadInspection"("orgId", "loadId")
  WHERE "status" <> 'Voided';
