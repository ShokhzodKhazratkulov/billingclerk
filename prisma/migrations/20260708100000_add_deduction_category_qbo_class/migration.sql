-- P2-3 + P2-2 (financial-architecture-audit §P2, Phase B Stage 1): adds a
-- cost-center category to RecurringDeduction, a back-reference from a settlement
-- line to the RecurringDeduction it was drawn from (so the QBO Bill push can label
-- the line by category), and a durable Driver→QBO-Class pointer (Plus tier).
--
-- All columns are additive + nullable — dormant by design (Class tagging no-ops
-- until the org is on QBO Plus and connected; category is optional metadata). NO
-- RLS block on any of these: SettlementLine / Driver / RecurringDeduction already
-- carry the tenant_isolation policy from the baseline migration, and adding a
-- nullable column (or a nullable-FK index) to an existing tenant table changes no
-- policy and opens no coverage gap (same rationale as 20260708000000_add_qbo_bill_push).

-- RecurringDeduction: cost-center category. "Insurance" | "ELD" | "Parking" |
-- "TruckCharge" | "Admin" | "Other" (comment-documented union, house style — no
-- Prisma enum); null = uncategorized legacy row.
-- AlterTable
ALTER TABLE "RecurringDeduction" ADD COLUMN     "category" TEXT;

-- SettlementLine: back-reference to the RecurringDeduction a line was drawn from.
-- SetNull FK — a deleted deduction never mutates a frozen statement (mirrors the
-- planId relation on the same table).
-- AlterTable
ALTER TABLE "SettlementLine" ADD COLUMN     "recurringDeductionId" TEXT;

-- Driver: durable pointer to this driver's QBO Class (Plus tier). A mapping, not a
-- cache; clear the column to force a re-resolve.
-- AlterTable
ALTER TABLE "Driver" ADD COLUMN     "qboClassId" TEXT;

-- CreateIndex: the nullable-FK lookup index for the new back-reference.
CREATE INDEX "SettlementLine_orgId_recurringDeductionId_idx" ON "SettlementLine"("orgId", "recurringDeductionId");

-- AddForeignKey: SetNull so deleting a RecurringDeduction leaves the frozen line's
-- label + amount + category snapshot intact, only nulling the link.
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_recurringDeductionId_fkey" FOREIGN KEY ("recurringDeductionId") REFERENCES "RecurringDeduction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: categorize the live seeded RecurringDeduction rows by description.
-- Idempotent + NULL-guarded (only touches rows that are still uncategorized), so a
-- re-run is a no-op. Matches the 3 known prod rows for the connected org (Insurance
-- $500/wk, ELD $50/wk, Parking $80.77/wk). ILIKE = case-insensitive substring; the
-- three predicates are disjoint on the known descriptions, and the NULL guard means
-- an already-set category is never overwritten even if a description matched two.
UPDATE "RecurringDeduction" SET "category" = 'Insurance' WHERE "category" IS NULL AND "description" ILIKE '%insurance%';
UPDATE "RecurringDeduction" SET "category" = 'ELD'       WHERE "category" IS NULL AND "description" ILIKE '%eld%';
UPDATE "RecurringDeduction" SET "category" = 'Parking'   WHERE "category" IS NULL AND "description" ILIKE '%parking%';
