-- Phase 7 native finance: an idempotency ledger for money mutations and a
-- driver-submitted expense claim. Both are tenant tables and carry the full
-- RLS trio (rls-coverage.test.ts enforces this).

CREATE TABLE "MobileFinanceCommand" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "resultJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MobileFinanceCommand_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MobileFinanceCommand_orgId_requestId_key"
  ON "MobileFinanceCommand"("orgId", "requestId");
CREATE INDEX "MobileFinanceCommand_orgId_loadId_createdAt_idx"
  ON "MobileFinanceCommand"("orgId", "loadId", "createdAt");

ALTER TABLE "MobileFinanceCommand" ADD CONSTRAINT "MobileFinanceCommand_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MobileFinanceCommand" ADD CONSTRAINT "MobileFinanceCommand_orgId_loadId_fkey"
  FOREIGN KEY ("orgId", "loadId") REFERENCES "Load"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DriverExpense" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "loadId" TEXT,
    "category" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "incurredOn" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "receiptKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'Submitted',
    "submittedByUserId" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "requestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DriverExpense_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DriverExpense_orgId_driverId_status_idx"
  ON "DriverExpense"("orgId", "driverId", "status");
CREATE INDEX "DriverExpense_orgId_status_submittedAt_idx"
  ON "DriverExpense"("orgId", "status", "submittedAt");

-- PARTIAL unique (C-1): requestId is nullable because an office-created expense
-- has no client request to deduplicate. A plain @@unique would let exactly one
-- NULL row exist per org in some engines and, worse, models the wrong intent —
-- only real request identities are constrained.
CREATE UNIQUE INDEX "DriverExpense_orgId_requestId_key"
  ON "DriverExpense"("orgId", "requestId") WHERE "requestId" IS NOT NULL;

-- amountCents must be a positive integer: a zero or negative expense claim is
-- nonsense, and enforcing it in the DB means no future caller can book one.
ALTER TABLE "DriverExpense" ADD CONSTRAINT "DriverExpense_amountCents_positive"
  CHECK ("amountCents" > 0);

ALTER TABLE "DriverExpense" ADD CONSTRAINT "DriverExpense_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DriverExpense" ADD CONSTRAINT "DriverExpense_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
-- SetNull, not Cascade: deleting a load must never silently destroy a driver's
-- unreimbursed money claim.
ALTER TABLE "DriverExpense" ADD CONSTRAINT "DriverExpense_loadId_fkey"
  FOREIGN KEY ("loadId") REFERENCES "Load"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Driver field attestation of COD cash collected at delivery. EVIDENCE only:
-- the authoritative COD recovery stays the office's Draft SettlementLine edit.
CREATE TABLE "CodCollection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "loadId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "collectedOn" TIMESTAMP(3) NOT NULL,
    "reportedByUserId" TEXT NOT NULL,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),
    "requestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CodCollection_pkey" PRIMARY KEY ("id")
);

-- One attestation per load: a correction re-states the row rather than
-- appending a second, conflicting claim about the same cash.
CREATE UNIQUE INDEX "CodCollection_orgId_loadId_key"
  ON "CodCollection"("orgId", "loadId");
CREATE INDEX "CodCollection_orgId_driverId_reportedAt_idx"
  ON "CodCollection"("orgId", "driverId", "reportedAt");

-- 0 is VALID ("collected nothing" is a real outcome); negative cash is not.
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_amountCents_nonnegative"
  CHECK ("amountCents" >= 0);
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_outcome_known"
  CHECK ("outcome" IN ('full', 'none', 'partial', 'office', 'other'));

ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_orgId_loadId_fkey"
  FOREIGN KEY ("orgId", "loadId") REFERENCES "Load"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_driverId_fkey"
  FOREIGN KEY ("driverId") REFERENCES "Driver"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CodCollection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CodCollection" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CodCollection"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE "MobileFinanceCommand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MobileFinanceCommand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "MobileFinanceCommand"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE "DriverExpense" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DriverExpense" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "DriverExpense"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));
