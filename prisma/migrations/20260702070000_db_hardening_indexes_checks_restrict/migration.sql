-- Phase 3 DB hardening (audit remediation).
--
-- 1. Auth-table indexes: better-auth scans Session/Account by userId and
--    Verification by identifier on every session-revoke/OAuth flow; Invitation
--    lists per-org. All were full scans (the compound uniques lead with other
--    columns).
-- 2. Load.driver FK: SET NULL -> RESTRICT. Deleting a driver must not silently
--    unassign their historical loads (payroll history). Settlement.driver was
--    already RESTRICT; this makes the two consistent.
-- 3. CHECK constraints: the ledger must never hold negative money (settle()/
--    settleManual() already throw app-side; this is the DB backstop against
--    raw-SQL/import paths), and SettlementLine.kind is a closed set the payable
--    calc switches on. Pre-flight on live data 2026-07-02: 0 violating rows.

-- DropForeignKey
ALTER TABLE "Load" DROP CONSTRAINT "Load_driverId_fkey";

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE INDEX "Invitation_orgId_idx" ON "Invitation"("orgId");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Verification_identifier_idx" ON "Verification"("identifier");

-- AddForeignKey
ALTER TABLE "Load" ADD CONSTRAINT "Load_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Money-sign backstop: integer cents are never negative in this ledger.
ALTER TABLE "Financials" ADD CONSTRAINT "Financials_money_nonneg_check"
  CHECK ("grossRate" >= 0 AND "driverPay" >= 0 AND "netProfit" >= 0);

-- SettlementLine amounts are magnitudes (sign implied by kind), kind is closed.
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_amount_nonneg_check"
  CHECK ("amountCents" >= 0);

ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_kind_check"
  CHECK ("kind" IN ('load', 'deduction', 'advance'));
