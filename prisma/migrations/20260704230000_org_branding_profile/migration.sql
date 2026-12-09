-- Phase 7 #4: Org profile / branding fields. All nullable, additive, no
-- backfill — the safe migration class (mirrors 20260702215649's nullable
-- Driver columns). Feeds the invoice/settlement PDF header. NO RLS block:
-- Organization is BOOTSTRAP_EXEMPT (keyed by its own id, no orgId column), so
-- rls-coverage does not apply and these columns create no coverage gap; app
-- code scopes every write by id = session.orgId.
-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "address" TEXT,
ADD COLUMN     "logoKey" TEXT,
ADD COLUMN     "mcNumber" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "remitTo" TEXT,
ADD COLUMN     "usDot" TEXT;
