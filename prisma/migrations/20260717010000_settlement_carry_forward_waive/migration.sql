-- Driver settlement statement PR-3: carry-forward ledger + per-statement waive.
-- Existing statements are legacy ledgerVersion=NULL with zero balances, so this
-- migration invents no historical debt and new chains start cleanly at zero.

ALTER TABLE "Settlement"
  ADD COLUMN "ledgerVersion" INTEGER,
  ADD COLUMN "openingBalanceCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "closingBalanceCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "payoutCents" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Settlement"
  ADD CONSTRAINT "Settlement_ledgerVersion_check"
    CHECK ("ledgerVersion" IS NULL OR "ledgerVersion" = 1),
  ADD CONSTRAINT "Settlement_payout_nonneg_check"
    CHECK ("payoutCents" >= 0);

ALTER TABLE "SettlementLine"
  ADD COLUMN "waivedAt" TIMESTAMP(3),
  ADD COLUMN "waivedReason" TEXT;

ALTER TABLE "SettlementLine"
  ADD CONSTRAINT "SettlementLine_waive_shape_check"
  CHECK (
    ("waivedAt" IS NULL AND "waivedReason" IS NULL)
    OR (
      "waivedAt" IS NOT NULL
      AND "waivedReason" IS NOT NULL
      AND "sourceType" = 'recurring'
      AND "sourceSnapshot" IS NOT NULL
    )
  );
