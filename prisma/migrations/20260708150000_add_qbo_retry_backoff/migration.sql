-- P2-4 (financial-architecture-audit §P2, Phase B / Stage 2): QBO push retry
-- backoff + dead-letter. Today the QBO push "retry" is an emergent property of the
-- daily cron's unfiltered selection — a failed row re-attempts every run forever.
-- This adds BOUNDED attempts + day-granularity backoff to both push targets
-- (Financials → invoice, Settlement → Bill):
--
--   qboAttempts      = count of CONSECUTIVE failed pushes. Reset to 0 on a
--                      successful push OR a manual retry. At QBO_MAX_ATTEMPTS (5)
--                      the row is DEAD-LETTERED: the cron's positive
--                      `qboAttempts < MAX` selection excludes it, so it is retried
--                      ONLY via the manual retry endpoint (Settings → QBO sync
--                      health). Non-nullable Int DEFAULT 0 so existing rows
--                      backfill automatically AND the cron's `{ lt: MAX }` filter
--                      is C-1-safe (no NULLs for a `<` to drop).
--   qboNextAttemptAt = earliest time the cron may auto-attempt again. NULL =
--                      eligible now (fresh row / just reset). After a failure the
--                      push module stamps it now + qboBackoffMs(attempts). The
--                      cron gates on `OR [nextAttemptAt IS NULL, nextAttemptAt <=
--                      now]` — a nullable-timestamp filter WITHOUT any `{not:}`.
--
-- All columns are additive; qboAttempts is NOT NULL with a DEFAULT (Postgres
-- backfills every existing row to 0 in one pass), qboNextAttemptAt is nullable.
-- NO RLS block: Financials and Settlement already carry the tenant_isolation
-- policy from the baseline migration, and adding columns to an existing tenant
-- table changes no policy and opens no coverage gap (same rationale as
-- 20260708000000_add_qbo_bill_push and 20260707120000_add_customer_quickpay_fee_percent).

-- Financials: invoice-push retry state.
-- AlterTable
ALTER TABLE "Financials" ADD COLUMN     "qboAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Financials" ADD COLUMN     "qboNextAttemptAt" TIMESTAMP(3);

-- Settlement: Bill-push retry state (identical semantics).
-- AlterTable
ALTER TABLE "Settlement" ADD COLUMN     "qboAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Settlement" ADD COLUMN     "qboNextAttemptAt" TIMESTAMP(3);
