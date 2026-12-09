-- AlterTable
ALTER TABLE "Driver" ADD COLUMN     "address" TEXT;

-- AlterTable
ALTER TABLE "Settlement" ADD COLUMN     "payrollId" TEXT,
ADD COLUMN     "statementNumber" INTEGER;

-- AlterTable
ALTER TABLE "SettlementLine" ADD COLUMN     "planId" TEXT;

-- CreateTable
CREATE TABLE "DeductionPlan" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "totalAmountCents" INTEGER NOT NULL,
    "installments" INTEGER NOT NULL,
    "perInstallmentCents" INTEGER NOT NULL,
    "appliedCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeductionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecurringDeduction" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "flatCents" INTEGER NOT NULL DEFAULT 0,
    "perMileCents" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecurringDeduction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeductionPlan_orgId_driverId_status_idx" ON "DeductionPlan"("orgId", "driverId", "status");

-- CreateIndex
CREATE INDEX "RecurringDeduction_orgId_driverId_active_idx" ON "RecurringDeduction"("orgId", "driverId", "active");

-- CreateIndex
CREATE INDEX "SettlementLine_orgId_planId_idx" ON "SettlementLine"("orgId", "planId");

-- AddForeignKey
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_planId_fkey" FOREIGN KEY ("planId") REFERENCES "DeductionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeductionPlan" ADD CONSTRAINT "DeductionPlan_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeductionPlan" ADD CONSTRAINT "DeductionPlan_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringDeduction" ADD CONSTRAINT "RecurringDeduction_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringDeduction" ADD CONSTRAINT "RecurringDeduction_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Phase S: RLS on the two new tenant tables — same tenant_isolation shape as
-- the baseline (rls-coverage.test.ts asserts DDL presence; rls-behavior.test.ts
-- proves filtering through the NOBYPASSRLS app role).
ALTER TABLE public."DeductionPlan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DeductionPlan" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DeductionPlan"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."RecurringDeduction" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RecurringDeduction" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."RecurringDeduction"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
