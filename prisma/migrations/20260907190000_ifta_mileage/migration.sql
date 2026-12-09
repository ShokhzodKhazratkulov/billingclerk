-- Wave D: IFTA worksheet — IftaMileageEntry.
--
-- Purely ADDITIVE. Jurisdiction miles are ENTERED per truck and quarter
-- (from the trip sheet / ELD summary); the TMS has no location authority
-- (plan §8 SAF-8) and never derives them. Fuel gallons by jurisdiction come
-- from the fuel ledger at read time. No tax rates: a worksheet, not a filing.
--
-- LOCKSTEP: ifta-lockstep.test.ts asserts the quarter/jurisdiction patterns
-- and the miles cap against src/lib/ifta/vocabulary.ts.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'ifta mileage migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."IftaMileageEntry" (
  "id"             TEXT NOT NULL,
  "orgId"          TEXT NOT NULL,
  "truckId"        TEXT NOT NULL,
  "quarter"        TEXT NOT NULL,
  "jurisdiction"   TEXT NOT NULL,
  -- Whole MILES, not money.
  "totalMiles"     INTEGER NOT NULL,
  "source"         TEXT,
  "createdByEmail" TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,

  CONSTRAINT "IftaMileageEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "IftaMileageEntry_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "IftaMileageEntry_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Mirrors QUARTER_PATTERN in src/lib/ifta/vocabulary.ts.
  CONSTRAINT "IftaMileageEntry_quarter_check"
    CHECK ("quarter" ~ '^[0-9]{4}-Q[1-4]$'),
  -- Mirrors JURISDICTION_PATTERN in src/lib/fuel/vocabulary.ts.
  CONSTRAINT "IftaMileageEntry_jurisdiction_check"
    CHECK ("jurisdiction" ~ '^[A-Z]{2}$'),
  -- Mirrors MAX_QUARTER_MILES in vocabulary.ts.
  CONSTRAINT "IftaMileageEntry_miles_check"
    CHECK ("totalMiles" BETWEEN 0 AND 1000000),
  CONSTRAINT "IftaMileageEntry_text_check"
    CHECK ("source" IS NULL OR length("source") BETWEEN 1 AND 200)
);

CREATE UNIQUE INDEX "IftaMileageEntry_orgId_truckId_quarter_jurisdiction_key"
  ON public."IftaMileageEntry"("orgId", "truckId", "quarter", "jurisdiction");
CREATE UNIQUE INDEX "IftaMileageEntry_orgId_id_key" ON public."IftaMileageEntry"("orgId", "id");
CREATE INDEX "IftaMileageEntry_orgId_quarter_idx" ON public."IftaMileageEntry"("orgId", "quarter");

ALTER TABLE public."IftaMileageEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."IftaMileageEntry" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."IftaMileageEntry"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
