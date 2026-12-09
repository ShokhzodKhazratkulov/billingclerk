-- CreateTable
CREATE TABLE "ArSnapshot" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "monthKey" TIMESTAMP(3) NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL,
    "currentCents" INTEGER NOT NULL,
    "d31_60Cents" INTEGER NOT NULL,
    "d61_90Cents" INTEGER NOT NULL,
    "d90plusCents" INTEGER NOT NULL,
    "overdueCents" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "openInvoiceCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- One snapshot per org per closed month (upsert target). All key fields are
-- NON-NULLABLE, so this is a plain UNIQUE — no PG NULL-distinctness trap (contrast
-- QboExpenseLine's nullable className, which forced delete+insert). Its leading
-- column also covers the read path's `ORDER BY "monthKey" DESC` per org, so no
-- separate index is created.
CREATE UNIQUE INDEX "ArSnapshot_orgId_monthKey_key" ON "ArSnapshot"("orgId", "monthKey");

-- AddForeignKey
ALTER TABLE "ArSnapshot" ADD CONSTRAINT "ArSnapshot_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Phase C: RLS on the AR snapshot table — ENABLE + FORCE + tenant_isolation, house
-- shape (rls-coverage.test.ts asserts FORCE + policy for every orgId table;
-- rls-behavior proves filtering via rls_app; clone of the QBO expense-cache migration
-- 20260708200000_add_qbo_expense_cache).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- QboExpenseLine/LoadInspection), and an explicit GRANT would break `prisma migrate
-- dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."ArSnapshot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ArSnapshot" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ArSnapshot"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
