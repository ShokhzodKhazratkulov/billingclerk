-- P2-1 (financial-architecture-audit §P2, Phase B): settlements → QBO vendor Bills
-- (1099). Adds the vendor-Bill push state that mirrors the invoice-push fields on
-- Financials, plus a durable Driver→QBO-Vendor pointer, plus an error-text column
-- on Financials so the invoice push path can persist WHY it failed (dead-letter).
--
-- All columns are additive + nullable — dormant by design (this ships before the
-- org has a QBO subscription; every code path no-ops when isQboConfigured() is
-- false). NO RLS block on any of these: Settlement / Driver / Financials already
-- carry the tenant_isolation policy from the baseline migration, and adding a
-- nullable column to an existing tenant table changes no policy and opens no
-- coverage gap (same rationale as 20260707120000_add_customer_quickpay_fee_percent).

-- Settlement: QBO vendor-Bill push state. qboBillId present = pushed (idempotency
-- guard). qboStatus is an ANNOTATION (null | "Synced" | "Error" | "Skipped"),
-- never a selection filter. qboLastError = truncated fault text, cleared on Synced.
-- AlterTable
ALTER TABLE "Settlement" ADD COLUMN     "qboBillId" TEXT;
ALTER TABLE "Settlement" ADD COLUMN     "qboStatus" TEXT;
ALTER TABLE "Settlement" ADD COLUMN     "qboSyncedAt" TIMESTAMP(3);
ALTER TABLE "Settlement" ADD COLUMN     "qboLastError" TEXT;

-- Driver: durable pointer to this driver's QBO Vendor (1099-flagged). A mapping,
-- not a cache; clear the column to force a re-resolve.
-- AlterTable
ALTER TABLE "Driver" ADD COLUMN     "qboVendorId" TEXT;

-- Financials: truncated QBO fault text for the invoice-push dead-letter view.
-- Cleared (set null) on the next Synced write.
-- AlterTable
ALTER TABLE "Financials" ADD COLUMN     "qboLastError" TEXT;
