-- Fuel ledger (Wave D): FuelTransaction — the fuel purchase register per
-- truck that MPG, per-unit cost (FLT-5), the driver fuel chargeback (ACC-9′)
-- and the IFTA worksheet read.
--
-- Purely ADDITIVE: one new tenant-owned table; nothing existing is touched.
-- 0 rows by construction. Mirrors 20260907120000_work_orders (hand-written,
-- BEGIN/COMMIT, composite tenant FKs, CHECK style, RLS trio).
--
-- WHY truckId / driverId ARE RESTRICT: a fuel purchase is cost history and
-- IFTA evidence; units are retired via archivedAt and drivers via status,
-- never deleted while history points at them (the drivers DELETE route maps
-- an FK refusal to a 409 through isFkViolation).
--
-- WHY importFingerprint HAS A PARTIAL UNIQUE: the same card statement
-- imported twice must insert nothing twice; a manual row has no fingerprint
-- and the predicate keeps NULLs out of the index (C-1).
--
-- LOCKSTEP: src/lib/fuel/fuel-lockstep.test.ts asserts product/source sets,
-- the jurisdiction pattern, the numeric caps and the text limits against
-- src/lib/fuel/vocabulary.ts.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'fuel ledger migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."FuelTransaction" (
  "id"                 TEXT NOT NULL,
  "orgId"              TEXT NOT NULL,
  "truckId"            TEXT NOT NULL,
  "driverId"           TEXT,
  -- Day-grain, UTC midnight (date-utils.ts only).
  "purchasedOn"        TIMESTAMP(3) NOT NULL,
  "jurisdiction"       TEXT NOT NULL,
  "productType"        TEXT NOT NULL DEFAULT 'Diesel',
  -- Integer THOUSANDTHS of a gallon. Never a float.
  "gallonsThousandths" INTEGER NOT NULL,
  "totalCents"         INTEGER NOT NULL,
  "odometer"           INTEGER,
  "vendorName"         TEXT,
  "location"           TEXT,
  "cardRef"            TEXT,
  "receiptRef"         TEXT,
  "notes"              TEXT,
  "source"             TEXT NOT NULL DEFAULT 'manual',
  "importFileName"     TEXT,
  "importFingerprint"  TEXT,
  "chargeback"         BOOLEAN NOT NULL DEFAULT false,
  -- ACC-9′'s receipt: the settlement line that deducted this purchase.
  "chargebackLineId"   TEXT,
  "voidedAt"           TIMESTAMP(3),
  "voidReason"         TEXT,
  "createdByEmail"     TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL,

  CONSTRAINT "FuelTransaction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FuelTransaction_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FuelTransaction_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "FuelTransaction_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  -- Mirrors FUEL_PRODUCTS / FUEL_SOURCES / JURISDICTION_PATTERN in vocabulary.ts.
  CONSTRAINT "FuelTransaction_product_check"
    CHECK ("productType" IN ('Diesel', 'DEF', 'Gasoline', 'Other')),
  CONSTRAINT "FuelTransaction_source_check"
    CHECK ("source" IN ('manual', 'import')),
  CONSTRAINT "FuelTransaction_jurisdiction_check"
    CHECK ("jurisdiction" ~ '^[A-Z]{2}$'),
  -- Mirrors MAX_GALLONS_THOUSANDTHS / MAX_FUEL_TOTAL_CENTS / MAX_FUEL_ODOMETER.
  CONSTRAINT "FuelTransaction_gallons_check"
    CHECK ("gallonsThousandths" BETWEEN 1 AND 10000000),
  CONSTRAINT "FuelTransaction_total_check"
    CHECK ("totalCents" BETWEEN 0 AND 100000000),
  CONSTRAINT "FuelTransaction_odometer_check"
    CHECK ("odometer" IS NULL OR "odometer" BETWEEN 0 AND 2000000),
  -- An import carries its provenance; a manual row carries none.
  CONSTRAINT "FuelTransaction_import_check"
    CHECK (("source" = 'import') = ("importFingerprint" IS NOT NULL)),
  CONSTRAINT "FuelTransaction_void_check"
    CHECK ("voidReason" IS NULL OR "voidedAt" IS NOT NULL),
  -- Mirrors FUEL_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "FuelTransaction_text_check"
    CHECK (
      ("vendorName"     IS NULL OR length("vendorName")     BETWEEN 1 AND 120) AND
      ("location"       IS NULL OR length("location")       BETWEEN 1 AND 120) AND
      ("cardRef"        IS NULL OR length("cardRef")        BETWEEN 1 AND 40)  AND
      ("receiptRef"     IS NULL OR length("receiptRef")     BETWEEN 1 AND 60)  AND
      ("notes"          IS NULL OR length("notes")          BETWEEN 1 AND 1000) AND
      ("importFileName" IS NULL OR length("importFileName") BETWEEN 1 AND 200) AND
      ("voidReason"     IS NULL OR length("voidReason")     BETWEEN 1 AND 500) AND
      ("createdByEmail" IS NULL OR length("createdByEmail") BETWEEN 1 AND 200)
    )
);

CREATE UNIQUE INDEX "FuelTransaction_orgId_id_key" ON public."FuelTransaction"("orgId", "id");
CREATE UNIQUE INDEX "FuelTransaction_orgId_importFingerprint_key"
  ON public."FuelTransaction"("orgId", "importFingerprint") WHERE "importFingerprint" IS NOT NULL;
CREATE INDEX "FuelTransaction_orgId_truckId_purchasedOn_idx" ON public."FuelTransaction"("orgId", "truckId", "purchasedOn");
CREATE INDEX "FuelTransaction_orgId_driverId_purchasedOn_idx" ON public."FuelTransaction"("orgId", "driverId", "purchasedOn");
CREATE INDEX "FuelTransaction_orgId_purchasedOn_idx" ON public."FuelTransaction"("orgId", "purchasedOn");
CREATE INDEX "FuelTransaction_orgId_jurisdiction_purchasedOn_idx" ON public."FuelTransaction"("orgId", "jurisdiction", "purchasedOn");
CREATE INDEX "FuelTransaction_orgId_importFingerprint_idx" ON public."FuelTransaction"("orgId", "importFingerprint");

ALTER TABLE public."FuelTransaction" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."FuelTransaction" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."FuelTransaction"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
