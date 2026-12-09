-- Additive only: existing settlement rows keep the historical delivery-date
-- behavior through the DB default; no old line snapshots are fabricated.
ALTER TABLE "Settlement"
  ADD COLUMN "eligibilityBasis" TEXT NOT NULL DEFAULT 'deliveryDate';

ALTER TABLE "Settlement"
  ADD CONSTRAINT "Settlement_eligibilityBasis_check"
  CHECK ("eligibilityBasis" IN ('deliveryDate', 'pickupDate'));

ALTER TABLE "OrgConfig"
  ADD CONSTRAINT "OrgConfig_settlement_eligibility_basis_check"
  CHECK ("key" <> 'settlement.eligibilityBasis' OR "value" IN ('deliveryDate', 'pickupDate'));

-- Measured settlement collector paths: tenant+driver delivered unsettled pool,
-- ordered/filtered by the chosen basis. The existing org/status/createdAt index
-- covers the final legacy fallback arm.
CREATE INDEX "Load_settlement_delivery_pool_idx"
  ON "Load"("orgId", "driverId", "deliveryDate", "id")
  WHERE "status" = 'Delivered' AND "settledOnSettlementId" IS NULL;

CREATE INDEX "Load_settlement_pickup_pool_idx"
  ON "Load"("orgId", "driverId", "pickupDate", "id")
  WHERE "status" = 'Delivered' AND "settledOnSettlementId" IS NULL;

-- Existing dispatch/load guards preflight by tenant + load + line kind.
CREATE INDEX "SettlementLine_orgId_loadId_kind_idx"
  ON "SettlementLine"("orgId", "loadId", "kind");
