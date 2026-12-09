-- ACC-8 + ACC-9′ (Wave D): driver escrow and fuel chargeback as settlement
-- sources.
--
-- 1. SettlementLine_kind_check is RE-ISSUED with 'escrow-release' — an
--    EARNING kind (src/lib/settlement-kinds.ts EARNING_KINDS). Both halves
--    ship together, exactly as 20260811180000_settlement_earning_kinds did
--    for 'trip', and settlement-kinds.test.ts asserts the sign at every
--    layer (computePayable, grossPay/totalWithheld, totalsFor, the QBO Bill
--    mapper, the statement builder). The "$4,816 swing" the plan warned
--    about is what those tests exist to make impossible.
-- 2. SettlementLine_sourceType_check is RE-ISSUED with 'escrow-contribution'
--    (a deduction), 'escrow-release' (the earning) and 'fuel-chargeback' (a
--    deduction), each with a shape CHECK tying kind and sourceType together
--    so a mislabelled row cannot exist.
-- 3. DriverEscrowAccount: the plan (target, per-statement cap) and a pending
--    release request. The balance is DERIVED from finalized lines (C-31).
-- 4. Driver.fuelChargebackDefault: the per-driver default for new purchases.
--
-- LOCKSTEP: settlement-kinds.test.ts (kinds), escrow-lockstep.test.ts
-- (statuses, money cap, source types).
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'escrow/fuel chargeback migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

ALTER TABLE "SettlementLine" DROP CONSTRAINT "SettlementLine_kind_check";
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_kind_check"
  CHECK ("kind" IN ('load', 'trip', 'deduction', 'advance', 'cod-collected', 'escrow-release'));

ALTER TABLE "SettlementLine" DROP CONSTRAINT "SettlementLine_sourceType_check";
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_sourceType_check"
  CHECK ("sourceType" IS NULL OR "sourceType" IN ('load-pay', 'trip-pay', 'claim', 'cod', 'plan', 'recurring', 'manual', 'escrow-contribution', 'escrow-release', 'fuel-chargeback'));

-- An escrow release is ALWAYS the earning kind with its own source and a
-- snapshot; and that source is never carried by any other kind.
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_escrow_release_shape_check"
  CHECK ("kind" <> 'escrow-release' OR ("sourceType" = 'escrow-release' AND "loadId" IS NULL AND "sourceSnapshot" IS NOT NULL AND "planId" IS NULL AND "recurringDeductionId" IS NULL));
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_escrow_release_source_only_check"
  CHECK ("sourceType" <> 'escrow-release' OR "kind" = 'escrow-release');
-- The two Wave D withholdings are plain deductions with a snapshot.
ALTER TABLE "SettlementLine" ADD CONSTRAINT "SettlementLine_wave_d_deduction_shape_check"
  CHECK ("sourceType" NOT IN ('escrow-contribution', 'fuel-chargeback') OR ("kind" = 'deduction' AND "sourceSnapshot" IS NOT NULL AND "loadId" IS NULL));

ALTER TABLE "Driver" ADD COLUMN "fuelChargebackDefault" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE public."DriverEscrowAccount" (
  "id"                   TEXT NOT NULL,
  "orgId"                TEXT NOT NULL,
  "driverId"             TEXT NOT NULL,
  -- Integer CENTS.
  "targetCents"          INTEGER NOT NULL,
  "perSettlementCents"   INTEGER NOT NULL,
  "status"               TEXT NOT NULL DEFAULT 'Active',
  "pendingReleaseCents"  INTEGER NOT NULL DEFAULT 0,
  "pendingReleaseReason" TEXT,
  "notes"                TEXT,
  "createdByEmail"       TEXT,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DriverEscrowAccount_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DriverEscrowAccount_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DriverEscrowAccount_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Mirrors ESCROW_STATUSES in src/lib/escrow/vocabulary.ts.
  CONSTRAINT "DriverEscrowAccount_status_check"
    CHECK ("status" IN ('Active', 'Paused', 'Closed')),
  -- Mirrors MAX_ESCROW_CENTS in vocabulary.ts. A per-statement cap of zero
  -- is not a plan.
  CONSTRAINT "DriverEscrowAccount_money_check"
    CHECK (
      "targetCents"         BETWEEN 0 AND 2000000000 AND
      "perSettlementCents"  BETWEEN 1 AND 2000000000 AND
      "pendingReleaseCents" BETWEEN 0 AND 2000000000
    ),
  -- A pending release carries its reason; none carries none.
  CONSTRAINT "DriverEscrowAccount_pending_check"
    CHECK (("pendingReleaseCents" = 0) = ("pendingReleaseReason" IS NULL)),
  -- Mirrors ESCROW_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "DriverEscrowAccount_text_check"
    CHECK (
      ("pendingReleaseReason" IS NULL OR length("pendingReleaseReason") BETWEEN 1 AND 500) AND
      ("notes" IS NULL OR length("notes") BETWEEN 1 AND 2000)
    )
);

CREATE UNIQUE INDEX "DriverEscrowAccount_orgId_driverId_key" ON public."DriverEscrowAccount"("orgId", "driverId");
CREATE UNIQUE INDEX "DriverEscrowAccount_orgId_id_key" ON public."DriverEscrowAccount"("orgId", "id");

ALTER TABLE public."DriverEscrowAccount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DriverEscrowAccount" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DriverEscrowAccount"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
