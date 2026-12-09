-- AlterTable
ALTER TABLE "InspectionDamage" ADD COLUMN     "view" TEXT,
ADD COLUMN     "x" DOUBLE PRECISION,
ADD COLUMN     "y" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "TelegramUser" ADD COLUMN     "driverId" TEXT;

-- CreateTable
CREATE TABLE "DriverInviteToken" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriverInviteToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoadCheckin" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoadCheckin_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DriverInviteToken_token_key" ON "DriverInviteToken"("token");

-- CreateIndex
CREATE INDEX "DriverInviteToken_orgId_driverId_idx" ON "DriverInviteToken"("orgId", "driverId");

-- CreateIndex
CREATE INDEX "LoadCheckin_orgId_loadId_idx" ON "LoadCheckin"("orgId", "loadId");

-- CreateIndex
CREATE INDEX "TelegramUser_orgId_driverId_idx" ON "TelegramUser"("orgId", "driverId");

-- AddForeignKey
ALTER TABLE "TelegramUser" ADD CONSTRAINT "TelegramUser_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverInviteToken" ADD CONSTRAINT "DriverInviteToken_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverInviteToken" ADD CONSTRAINT "DriverInviteToken_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoadCheckin" ADD CONSTRAINT "LoadCheckin_loadId_fkey" FOREIGN KEY ("loadId") REFERENCES "Load"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoadCheckin" ADD CONSTRAINT "LoadCheckin_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoadCheckin" ADD CONSTRAINT "LoadCheckin_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Driver TMA (S1): RLS on the ONE new tenant table — LoadCheckin. ENABLE +
-- FORCE + tenant_isolation, house shape (rls-coverage asserts FORCE; rls-behavior
-- proves filtering via rls_app; clone of 20260706231306_add_load_inspection_ebol).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- DriverDocument/LoadInspection), and an explicit GRANT would break `prisma
-- migrate dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."LoadCheckin" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."LoadCheckin" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."LoadCheckin"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- DriverInviteToken is DELIBERATELY NOT RLS-governed (BOOTSTRAP-EXEMPT — it is
-- listed in rls-coverage.test.ts's BOOTSTRAP_EXEMPT with this same rationale):
-- the bot's /start handler resolves the invite BY TOKEN BEFORE any org is known
-- (the bot has no web session; the sender's org is exactly what this token
-- establishes), so the app.current_org GUC cannot be set for that first lookup —
-- the same pre-GUC chicken-and-egg as Invitation, InspectionToken and
-- TelegramUser (see src/lib/telegram/org-context.ts). Security = 32-byte
-- crypto-random entropy on the token's UNIQUE lookup key; the org-side mint/
-- rotate/revoke routes filter by orgId in the app layer after verifying the
-- driver is in-org via withOrg. No explicit GRANT to rls_app here either (same
-- ALTER DEFAULT PRIVILEGES + shadow-DB reasoning as above).
