-- SAF-3 (Wave D): structured insurance policies — InsurancePolicy.
--
-- Purely ADDITIVE. The certificate-of-insurance PDF keeps its home in the
-- compliance catalog (Org / InsuranceCertificate); this table carries the
-- structured facts the plan cut pending OQ-7 (carrier, policy number,
-- limits, deductible, premium, term, certificate holders), shipped on the
-- owner's call (docs/QUICKMANAGE_SCORECARD_GAPS_2026-09-07.md).
--
-- Money is integer cents in INT32 columns like every other *Cents column;
-- the cap mirrors MAX_INSURANCE_CENTS in src/lib/insurance/vocabulary.ts.
-- "Expiring soon" is NOT stored: it is derived on read from expiresOn and
-- the compliance lead days for InsuranceCertificate (C-31).
--
-- LOCKSTEP: insurance-lockstep.test.ts asserts the vocabulary, the money
-- cap and the text limits against this file.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'insurance policies migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."InsurancePolicy" (
  "id"                  TEXT NOT NULL,
  "orgId"               TEXT NOT NULL,
  "coverageKind"        TEXT NOT NULL,
  "insurerName"         TEXT NOT NULL,
  "policyNumber"        TEXT NOT NULL,
  "agentName"           TEXT,
  "agentPhone"          TEXT,
  "agentEmail"          TEXT,
  -- Integer CENTS.
  "limitCents"          INTEGER NOT NULL,
  "aggregateLimitCents" INTEGER,
  "deductibleCents"     INTEGER,
  "premiumCents"        INTEGER,
  -- Day-grain, UTC midnight (date-utils.ts only).
  "effectiveOn"         TIMESTAMP(3) NOT NULL,
  "expiresOn"           TIMESTAMP(3) NOT NULL,
  "cancelledOn"         TIMESTAMP(3),
  "cancellationReason"  TEXT,
  "certificateHolders"  JSONB NOT NULL DEFAULT '[]',
  "notes"               TEXT,
  "createdByEmail"      TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "InsurancePolicy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InsurancePolicy_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,

  -- Mirrors COVERAGE_KINDS in vocabulary.ts.
  CONSTRAINT "InsurancePolicy_coverageKind_check"
    CHECK ("coverageKind" IN ('AutoLiability', 'GeneralLiability', 'Cargo', 'PhysicalDamage', 'WorkersComp', 'Umbrella', 'NonTruckingLiability', 'TrailerInterchange', 'Other')),
  -- Mirrors MAX_INSURANCE_CENTS in vocabulary.ts.
  CONSTRAINT "InsurancePolicy_money_check"
    CHECK (
      "limitCents" BETWEEN 0 AND 2000000000 AND
      ("aggregateLimitCents" IS NULL OR "aggregateLimitCents" BETWEEN 0 AND 2000000000) AND
      ("deductibleCents"     IS NULL OR "deductibleCents"     BETWEEN 0 AND 2000000000) AND
      ("premiumCents"        IS NULL OR "premiumCents"        BETWEEN 0 AND 2000000000)
    ),
  CONSTRAINT "InsurancePolicy_term_check"
    CHECK ("expiresOn" > "effectiveOn" AND ("cancelledOn" IS NULL OR "cancelledOn" >= "effectiveOn")),
  -- A cancellation carries its reason; a live policy carries neither.
  CONSTRAINT "InsurancePolicy_cancel_check"
    CHECK (("cancelledOn" IS NULL) = ("cancellationReason" IS NULL)),
  CONSTRAINT "InsurancePolicy_holders_check"
    CHECK (jsonb_typeof("certificateHolders") = 'array'),
  -- Mirrors INSURANCE_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "InsurancePolicy_text_check"
    CHECK (
      length("insurerName")  BETWEEN 1 AND 160 AND
      length("policyNumber") BETWEEN 1 AND 80  AND
      ("agentName"          IS NULL OR length("agentName")          BETWEEN 1 AND 120)  AND
      ("agentPhone"         IS NULL OR length("agentPhone")         BETWEEN 1 AND 40)   AND
      ("agentEmail"         IS NULL OR length("agentEmail")         BETWEEN 1 AND 160)  AND
      ("cancellationReason" IS NULL OR length("cancellationReason") BETWEEN 1 AND 500)  AND
      ("notes"              IS NULL OR length("notes")              BETWEEN 1 AND 2000)
    )
);

CREATE UNIQUE INDEX "InsurancePolicy_orgId_id_key" ON public."InsurancePolicy"("orgId", "id");
CREATE INDEX "InsurancePolicy_orgId_expiresOn_idx" ON public."InsurancePolicy"("orgId", "expiresOn");
CREATE INDEX "InsurancePolicy_orgId_coverageKind_idx" ON public."InsurancePolicy"("orgId", "coverageKind");

ALTER TABLE public."InsurancePolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InsurancePolicy" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."InsurancePolicy"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
