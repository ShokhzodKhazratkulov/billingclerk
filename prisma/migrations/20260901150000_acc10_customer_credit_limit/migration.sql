-- ACC-10: an optional per-customer credit ceiling, stored in integer cents.
-- NULL means no ceiling is configured; zero is a real ceiling (no new exposure).
ALTER TABLE "Customer"
  ADD COLUMN "creditLimitCents" INTEGER;

ALTER TABLE "Customer"
  ADD CONSTRAINT "Customer_creditLimitCents_nonnegative"
  CHECK ("creditLimitCents" IS NULL OR "creditLimitCents" >= 0);
