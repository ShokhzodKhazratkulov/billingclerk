-- CreateTable
CREATE TABLE "QboExpenseLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "accountName" TEXT NOT NULL,
    "className" TEXT,
    "amountCents" INTEGER NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QboExpenseLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QboExpenseLine_orgId_periodStart_periodEnd_idx" ON "QboExpenseLine"("orgId", "periodStart", "periodEnd");

-- AddForeignKey
ALTER TABLE "QboExpenseLine" ADD CONSTRAINT "QboExpenseLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- P2-5: RLS on the QBO expense cache — ENABLE + FORCE + tenant_isolation, house
-- shape (rls-coverage.test.ts asserts FORCE + policy for every orgId table;
-- rls-behavior proves filtering via rls_app; clone of the eBOL migration
-- 20260706231306_add_load_inspection_ebol).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- LoadInspection), and an explicit GRANT would break `prisma migrate dev`'s
-- shadow database, which has no rls_app role.
ALTER TABLE public."QboExpenseLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."QboExpenseLine" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."QboExpenseLine"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
