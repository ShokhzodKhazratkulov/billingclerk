-- CreateTable: ProcessedUpdate — idempotency ledger for inline bot updates
-- (voice + text intents). See schema.prisma for the full rationale.
CREATE TABLE "ProcessedUpdate" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "updateId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: the idempotency key — a Telegram re-delivery of the same update
-- for the same tenant collides here and is dropped by the caller.
CREATE UNIQUE INDEX "ProcessedUpdate_orgId_updateId_key" ON "ProcessedUpdate"("orgId", "updateId");

-- CreateIndex: retention sweeps delete by age.
CREATE INDEX "ProcessedUpdate_createdAt_idx" ON "ProcessedUpdate"("createdAt");

-- AddForeignKey
ALTER TABLE "ProcessedUpdate" ADD CONSTRAINT "ProcessedUpdate_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on ProcessedUpdate — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage asserts FORCE; writes happen inside withOrg so the GUC is set).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already
-- grants rls_app DML on new owner-created tables (verified live against Neon —
-- same as DriverDocument), and an explicit GRANT would break `prisma migrate
-- dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."ProcessedUpdate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ProcessedUpdate" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ProcessedUpdate"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
