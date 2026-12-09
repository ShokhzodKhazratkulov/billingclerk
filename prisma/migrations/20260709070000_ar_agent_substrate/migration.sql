-- AR Collections Agent — data substrate (Stage 1 + 2).
--   (a) Financials.paidAmountCents — measured amount received (nullable, NEVER 0).
--   (b) DunningEvent — per-invoice outreach ledger (escalation stage is DERIVED
--       from these rows, never stored).
--   (c) AgentAction — shared proposal/inbox spine for all future product agents.
--   (d) FULL RLS on both new tenant tables (rls-coverage.test.ts enforces it).
--   (e) Idempotent data backfill: link every Load with a customerName to a Customer.
--   (f) Data correction: NULL the stale paidDate on non-Paid rows (see below).

-- AlterTable: Financials.paidAmountCents — integer CENTS actually received. Additive
-- + NULLABLE, so every existing row backfills as NULL (= UNKNOWN, NOT 0 — a stored 0
-- would mean "paid nothing", C-5). NO RLS block: Financials already carries the
-- tenant_isolation policy from the baseline; a nullable column adds no coverage gap.
ALTER TABLE "Financials" ADD COLUMN     "paidAmountCents" INTEGER;

-- Data correction (adversarial FIX 2, live evidence): prod carries 2 rows sitting
-- in a NON-Paid status ("Sent") with a non-null paidDate — leftovers of un-pay
-- corrections made BEFORE the loads-PUT leavingPaid logic cleared paidDate. A
-- stale paidDate on an unpaid row is actively harmful twice over: (1) it made the
-- old conflated becomingPaid flag read false, mis-routing a legitimate mark-Paid
-- (the handler is now decoupled regardless), and (2) it hides the row from the
-- billing cron's Overdue promotion, whose selection predicate requires
-- "paidDate" IS NULL — so a genuinely past-due Sent invoice never escalates.
-- invoiceStatus is NOT NULL (String @default("Pending")), so the bare <> predicate
-- drops no rows (C-1 safe). Idempotent: once cleared, re-runs match 0 rows.
UPDATE "Financials" SET "paidDate" = NULL
WHERE "invoiceStatus" <> 'Paid' AND "paidDate" IS NOT NULL;

-- CreateTable: DunningEvent — per-invoice outreach ledger (append-only).
CREATE TABLE "DunningEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "financialsId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "toEmail" TEXT,
    "outcome" TEXT NOT NULL,
    "agentReasoning" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DunningEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DunningEvent_orgId_customerId_sentAt_idx" ON "DunningEvent"("orgId", "customerId", "sentAt");
CREATE INDEX "DunningEvent_orgId_financialsId_idx" ON "DunningEvent"("orgId", "financialsId");

-- CreateTable: AgentAction — shared proposal/inbox spine for all product agents.
CREATE TABLE "AgentAction" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "reasoning" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Proposed',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentAction_orgId_status_createdAt_idx" ON "AgentAction"("orgId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "DunningEvent" ADD CONSTRAINT "DunningEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DunningEvent" ADD CONSTRAINT "DunningEvent_financialsId_fkey" FOREIGN KEY ("financialsId") REFERENCES "Financials"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DunningEvent" ADD CONSTRAINT "DunningEvent_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentAction" ADD CONSTRAINT "AgentAction_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on the two new tenant tables — ENABLE + FORCE + tenant_isolation, house shape
-- (rls-coverage.test.ts asserts FORCE + policy for every orgId table; rls-behavior
-- proves filtering via rls_app; clone of migration 20260708210000_add_ar_snapshot).
-- No explicit GRANT to rls_app: the DB's ALTER DEFAULT PRIVILEGES already grants
-- rls_app DML on new owner-created tables (verified live against Neon — same as
-- ArSnapshot/QboExpenseLine/LoadInspection), and an explicit GRANT would break
-- `prisma migrate dev`'s shadow database, which has no rls_app role.
ALTER TABLE public."DunningEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DunningEvent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DunningEvent"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."AgentAction" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AgentAction" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."AgentAction"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- Data backfill: link every Load to a Customer (P2 made customerId the relational
-- source of truth, but pre-P2 loads carry only the denormalized customerName). Two
-- steps, both IDEMPOTENT (re-running this migration is a no-op after the first run):
--
--   1. INSERT the missing Customer rows, one per distinct (orgId, trimmed name) that
--      some Load references but no Customer row exists for yet. id via
--      gen_random_uuid()::text (the AppConfig-insert precedent in invoice.ts), and
--      updatedAt = now() (the column is NOT NULL with no DB default — Prisma fills it
--      app-side, so a raw INSERT must supply it). status/emails/phones/createdAt fall
--      to their DB defaults. ON CONFLICT ("orgId", name) DO NOTHING makes re-runs and
--      any concurrent first-sight load-create a no-op instead of a duplicate-key error.
--      Empty/blank customerName is SKIPPED (btrim(...) <> '') — a nameless load must
--      not spawn a blank "" Customer that comingles unrelated brokers.
--
--   2. UPDATE every Load whose customerId is still NULL to point at the Customer that
--      matches its trimmed name within its org. Loads with a blank name (no matching
--      Customer) stay NULL. Runs against ALL rows; RLS is not engaged here (migrations
--      run as the table owner, which bypasses RLS), so this sees every tenant's rows.
--
-- NOTE this runs OUTSIDE app RLS: the migration role owns the tables and is not
-- rls_app, so btrim-match across all orgs is exactly one pass, no per-tenant loop.
INSERT INTO "Customer" ("id", "orgId", "name", "updatedAt")
SELECT gen_random_uuid()::text, l."orgId", btrim(l."customerName"), now()
FROM (
  SELECT DISTINCT "orgId", btrim("customerName") AS "customerName"
  FROM "Load"
  WHERE "customerName" IS NOT NULL AND btrim("customerName") <> ''
) AS l
ON CONFLICT ("orgId", "name") DO NOTHING;

UPDATE "Load" AS l
SET "customerId" = c."id"
FROM "Customer" AS c
WHERE l."customerId" IS NULL
  AND l."customerName" IS NOT NULL
  AND btrim(l."customerName") <> ''
  AND c."orgId" = l."orgId"
  AND c."name" = btrim(l."customerName");
