-- AlterTable
ALTER TABLE "Driver" ADD COLUMN     "hireDate" TIMESTAMP(3),
ADD COLUMN     "licenseExpiration" TIMESTAMP(3),
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "operableOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "trailerType" TEXT,
ADD COLUMN     "unitCount" INTEGER;

-- CreateTable
CREATE TABLE "DriverDocument" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "fileKey" TEXT,
    "filename" TEXT,
    "expirationDate" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriverDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DriverDocument_orgId_driverId_idx" ON "DriverDocument"("orgId", "driverId");

-- CreateIndex
CREATE INDEX "DriverDocument_orgId_expirationDate_idx" ON "DriverDocument"("orgId", "expirationDate");

-- AddForeignKey
ALTER TABLE "DriverDocument" ADD CONSTRAINT "DriverDocument_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverDocument" ADD CONSTRAINT "DriverDocument_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Phase D: RLS on DriverDocument — ENABLE + FORCE + tenant_isolation, house
-- shape (rls-coverage asserts FORCE; rls-behavior proves filtering via rls_app).
ALTER TABLE public."DriverDocument" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DriverDocument" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DriverDocument"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
