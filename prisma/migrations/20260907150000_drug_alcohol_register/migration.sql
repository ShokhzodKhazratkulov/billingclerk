-- SAF-7 (Wave D): drug & alcohol program register — DrugAlcoholPoolMembership
-- and DrugAlcoholTest. In-house register shipped on the owner's call
-- (docs/QUICKMANAGE_SCORECARD_GAPS_2026-09-07.md OQ-9); where a consortium /
-- TPA portal is the authority of record, this register is the carrier's own
-- copy and the page says so.
--
-- Purely ADDITIVE. No money columns. Mirrors 20260907130000_maintenance_
-- schedules (hand-written, BEGIN/COMMIT, composite tenant FKs, CHECK style,
-- RLS trio, column-list SET NULL).
--
-- WHY driverId IS RESTRICT: a test result is the driver's history and must
-- outlive a careless delete (the compliance-driver-delete-restrict posture).
-- WHY result DEFAULTS TO Pending: a result that has not arrived is pending;
-- only a typed result date turns it into anything else
-- (DrugAlcoholTest_result_date_check).
--
-- LOCKSTEP: drug-alcohol-lockstep.test.ts asserts the vocabularies and text
-- limits against src/lib/drug-alcohol/vocabulary.ts.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'drug & alcohol register migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."DrugAlcoholPoolMembership" (
  "id"             TEXT NOT NULL,
  "orgId"          TEXT NOT NULL,
  "driverId"       TEXT NOT NULL,
  "consortiumName" TEXT NOT NULL,
  -- Day-grain, UTC midnight (date-utils.ts only).
  "enrolledOn"     TIMESTAMP(3) NOT NULL,
  "removedOn"      TIMESTAMP(3),
  "removalReason"  TEXT,
  "notes"          TEXT,
  "createdByEmail" TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DrugAlcoholPoolMembership_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DrugAlcoholPoolMembership_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DrugAlcoholPoolMembership_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DrugAlcoholPoolMembership_dates_check"
    CHECK ("removedOn" IS NULL OR "removedOn" >= "enrolledOn"),
  -- Mirrors DA_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "DrugAlcoholPoolMembership_text_check"
    CHECK (
      length("consortiumName") BETWEEN 1 AND 120 AND
      ("removalReason" IS NULL OR length("removalReason") BETWEEN 1 AND 500) AND
      ("notes" IS NULL OR length("notes") BETWEEN 1 AND 2000)
    )
);

CREATE UNIQUE INDEX "DrugAlcoholPoolMembership_orgId_id_key" ON public."DrugAlcoholPoolMembership"("orgId", "id");
-- ONE open membership per driver (PARTIAL, C-1).
CREATE UNIQUE INDEX "DrugAlcoholPoolMembership_open_key"
  ON public."DrugAlcoholPoolMembership"("orgId", "driverId") WHERE "removedOn" IS NULL;
CREATE INDEX "DrugAlcoholPoolMembership_orgId_driverId_idx" ON public."DrugAlcoholPoolMembership"("orgId", "driverId");

ALTER TABLE public."DrugAlcoholPoolMembership" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DrugAlcoholPoolMembership" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DrugAlcoholPoolMembership"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

CREATE TABLE public."DrugAlcoholTest" (
  "id"             TEXT NOT NULL,
  "orgId"          TEXT NOT NULL,
  "driverId"       TEXT NOT NULL,
  "testType"       TEXT NOT NULL,
  "substance"      TEXT NOT NULL DEFAULT 'Both',
  "orderedOn"      TIMESTAMP(3) NOT NULL,
  "collectedOn"    TIMESTAMP(3),
  "result"         TEXT NOT NULL DEFAULT 'Pending',
  "resultOn"       TIMESTAMP(3),
  "accidentId"     TEXT,
  "ccfNumber"      TEXT,
  "collectionSite" TEXT,
  "mroName"        TEXT,
  "notes"          TEXT,
  "voidedAt"       TIMESTAMP(3),
  "voidReason"     TEXT,
  "createdByEmail" TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DrugAlcoholTest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DrugAlcoholTest_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DrugAlcoholTest_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DrugAlcoholTest_orgId_accidentId_fkey"
    FOREIGN KEY ("orgId", "accidentId") REFERENCES public."Accident"("orgId", "id")
    ON DELETE SET NULL ("accidentId") ON UPDATE CASCADE,

  -- Mirrors DA_TEST_TYPES / DA_SUBSTANCES / DA_RESULTS in vocabulary.ts.
  CONSTRAINT "DrugAlcoholTest_testType_check"
    CHECK ("testType" IN ('PreEmployment', 'Random', 'PostAccident', 'ReasonableSuspicion', 'ReturnToDuty', 'FollowUp')),
  CONSTRAINT "DrugAlcoholTest_substance_check"
    CHECK ("substance" IN ('Drug', 'Alcohol', 'Both')),
  CONSTRAINT "DrugAlcoholTest_result_check"
    CHECK ("result" IN ('Pending', 'Negative', 'NegativeDilute', 'Positive', 'Refusal', 'Cancelled')),
  -- Pending ⇔ no result date; a result is a dated fact.
  CONSTRAINT "DrugAlcoholTest_result_date_check"
    CHECK (("result" = 'Pending') = ("resultOn" IS NULL)),
  CONSTRAINT "DrugAlcoholTest_dates_check"
    CHECK (
      ("collectedOn" IS NULL OR "collectedOn" >= "orderedOn") AND
      ("resultOn"    IS NULL OR "resultOn"    >= "orderedOn") AND
      ("resultOn" IS NULL OR "collectedOn" IS NULL OR "resultOn" >= "collectedOn")
    ),
  -- A void carries its reason; a live row carries neither.
  CONSTRAINT "DrugAlcoholTest_void_check"
    CHECK (("voidedAt" IS NULL) = ("voidReason" IS NULL)),
  -- Mirrors DA_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "DrugAlcoholTest_text_check"
    CHECK (
      ("ccfNumber"      IS NULL OR length("ccfNumber")      BETWEEN 1 AND 60)   AND
      ("collectionSite" IS NULL OR length("collectionSite") BETWEEN 1 AND 160)  AND
      ("mroName"        IS NULL OR length("mroName")        BETWEEN 1 AND 120)  AND
      ("notes"          IS NULL OR length("notes")          BETWEEN 1 AND 2000) AND
      ("voidReason"     IS NULL OR length("voidReason")     BETWEEN 1 AND 500)
    )
);

CREATE UNIQUE INDEX "DrugAlcoholTest_orgId_id_key" ON public."DrugAlcoholTest"("orgId", "id");
CREATE INDEX "DrugAlcoholTest_orgId_driverId_orderedOn_idx" ON public."DrugAlcoholTest"("orgId", "driverId", "orderedOn");
CREATE INDEX "DrugAlcoholTest_orgId_result_idx" ON public."DrugAlcoholTest"("orgId", "result");
CREATE INDEX "DrugAlcoholTest_orgId_accidentId_idx" ON public."DrugAlcoholTest"("orgId", "accidentId");

ALTER TABLE public."DrugAlcoholTest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DrugAlcoholTest" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DrugAlcoholTest"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
