-- Driver settlement statement PR-2: configurable COD recovery + claim proposals.
-- Existing organizations remain behavior-identical because the org policy lives
-- in OrgConfig and an absent row resolves to "off" in application code.

ALTER TABLE "Driver"
  ADD COLUMN "codSettlementPolicy" TEXT;

ALTER TABLE "Settlement"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "proposalSchemaVersion" INTEGER,
  ADD COLUMN "codPolicySnapshot" JSONB;

ALTER TABLE "Settlement"
  ADD CONSTRAINT "Settlement_proposalSchemaVersion_check"
  CHECK ("proposalSchemaVersion" IS NULL OR "proposalSchemaVersion" = 1);

ALTER TABLE "SettlementLine"
  ADD COLUMN "sourceType" TEXT,
  ADD COLUMN "proposedAmountCents" INTEGER,
  ADD COLUMN "codPolicy" TEXT,
  ADD COLUMN "policySource" TEXT,
  ADD COLUMN "overrideReason" TEXT,
  ADD COLUMN "sourceSnapshot" JSONB;

ALTER TABLE "Driver"
  ADD CONSTRAINT "Driver_codSettlementPolicy_check"
  CHECK ("codSettlementPolicy" IS NULL OR "codSettlementPolicy" IN ('off', 'full', 'companyShare'));

ALTER TABLE "SettlementLine"
  ADD CONSTRAINT "SettlementLine_proposedAmount_nonneg_check"
  CHECK ("proposedAmountCents" IS NULL OR "proposedAmountCents" >= 0),
  ADD CONSTRAINT "SettlementLine_sourceType_check"
  CHECK ("sourceType" IS NULL OR "sourceType" IN ('load-pay', 'claim', 'cod', 'plan', 'recurring', 'manual')),
  ADD CONSTRAINT "SettlementLine_codPolicy_check"
  CHECK ("codPolicy" IS NULL OR "codPolicy" IN ('off', 'full', 'companyShare')),
  ADD CONSTRAINT "SettlementLine_policySource_check"
  CHECK ("policySource" IS NULL OR "policySource" IN ('org', 'driver', 'line')),
  ADD CONSTRAINT "SettlementLine_cod_shape_check"
  CHECK (
    "kind" <> 'cod-collected'
    OR (
      "loadId" IS NOT NULL
      AND "sourceType" = 'cod'
      AND "codPolicy" IS NOT NULL
      AND "policySource" IS NOT NULL
      AND "proposedAmountCents" IS NOT NULL
      AND "sourceSnapshot" IS NOT NULL
    )
  );

-- Extend the existing closed kind vocabulary; amountCents remains a
-- non-negative magnitude and every non-load kind is subtraction-implied.
ALTER TABLE "SettlementLine" DROP CONSTRAINT "SettlementLine_kind_check";
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_kind_check"
  CHECK ("kind" IN ('load', 'deduction', 'advance', 'cod-collected'));
