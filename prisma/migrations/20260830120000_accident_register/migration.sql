-- SAF-6: accident register + Claim.accidentId. Additive only.
-- Every subject FK is RESTRICT because the register is retained evidence.
-- Ten CHECKs below mirror the pure accident modules; widen them only in a
-- later migration. This migration must run as a BYPASSRLS owner.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'accident register migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

DO $guard_claim$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'Claim'
  ) THEN
    RAISE EXCEPTION 'accident register migration requires the Claim table first'
      USING ERRCODE = 'P0001';
  END IF;
END
$guard_claim$;

CREATE TABLE public."Accident" (
  "id"                    TEXT NOT NULL,
  "orgId"                 TEXT NOT NULL,
  "accidentNumber"        TEXT NOT NULL,
  "createRequestId"       TEXT NOT NULL,
  "createFingerprint"     TEXT NOT NULL,
  "occurredOn"            TIMESTAMP(3) NOT NULL,
  "occurredTime"          TEXT,
  "state"                 TEXT,
  "city"                  TEXT,
  "locationNote"          TEXT,
  "driverId"              TEXT,
  "driverNameSnapshot"    TEXT,
  "truckId"               TEXT,
  "trailerId"             TEXT,
  "tripId"                TEXT,
  "loadId"                TEXT,
  "fatalities"            INTEGER NOT NULL DEFAULT 0,
  "injuries"              INTEGER NOT NULL DEFAULT 0,
  "towAway"               BOOLEAN NOT NULL DEFAULT false,
  "hazmatRelease"         BOOLEAN NOT NULL DEFAULT false,
  "driverCondition"       TEXT NOT NULL DEFAULT 'NoInjuries',
  "policeAgency"          TEXT,
  "policeReportNumber"    TEXT,
  "driverReceivedMovingTrafficCitationWithin32Hours" BOOLEAN NOT NULL DEFAULT false,
  "operatedOnPublicRoadInCommerce" BOOLEAN,
  "part382CoveredAndSafetySensitive" BOOLEAN,
  "excludedActivityOnly" BOOLEAN,
  "drugTestRequired"      BOOLEAN NOT NULL DEFAULT false,
  "drugTestCompletedOn"   TIMESTAMP(3),
  "preventability"        TEXT,
  "cargoVinSnapshot"      JSONB,
  "narrative"             TEXT,
  "policeReportVersionId" TEXT,
  "archivedAt"            TIMESTAMP(3),
  "version"               INTEGER NOT NULL DEFAULT 0,
  "recordedByEmail"       TEXT,
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Accident_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Accident_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Accident_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Accident_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Accident_orgId_trailerId_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Accident_orgId_tripId_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Accident_orgId_loadId_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Accident_orgId_policeReportVersionId_fkey"
    FOREIGN KEY ("orgId", "policeReportVersionId") REFERENCES public."ComplianceDocVersion"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  CONSTRAINT "Accident_driverCondition_check"
    CHECK ("driverCondition" IN ('NoInjuries', 'Injured', 'Hospitalized', 'Fatality')),
  CONSTRAINT "Accident_preventability_check"
    CHECK ("preventability" IS NULL OR "preventability" IN ('Preventable', 'NonPreventable', 'Undetermined')),
  CONSTRAINT "Accident_occurredTime_check"
    CHECK ("occurredTime" IS NULL OR "occurredTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "Accident_counts_check"
    CHECK ("fatalities" BETWEEN 0 AND 1000 AND "injuries" BETWEEN 0 AND 1000),
  CONSTRAINT "Accident_condition_counts_check"
    CHECK (
      ("driverCondition" <> 'Fatality' OR "fatalities" >= 1) AND
      ("driverCondition" <> 'Hospitalized' OR "injuries" >= 1)
    ),
  CONSTRAINT "Accident_drug_test_rule_check"
    CHECK (
      CASE
        WHEN "driverNameSnapshot" IS NULL OR "driverCondition" = 'Fatality'
          THEN NOT "drugTestRequired"
        ELSE
          "drugTestRequired"
          OR NOT (
            "operatedOnPublicRoadInCommerce" IS TRUE
            AND "part382CoveredAndSafetySensitive" IS TRUE
            AND "excludedActivityOnly" IS FALSE
            AND (
              "fatalities" > 0
              OR ("driverReceivedMovingTrafficCitationWithin32Hours" AND ("injuries" > 0 OR "towAway"))
            )
          )
      END
    ),
  CONSTRAINT "Accident_drug_test_completed_check"
    CHECK ("drugTestCompletedOn" IS NULL OR "drugTestRequired"),
  CONSTRAINT "Accident_text_check"
    CHECK (
      length("accidentNumber") BETWEEN 1 AND 40 AND
      length("createRequestId") BETWEEN 1 AND 100 AND
      length("createFingerprint") = 67 AND
      length("driverCondition") BETWEEN 1 AND 20 AND
      ("driverNameSnapshot" IS NULL OR length(btrim("driverNameSnapshot")) BETWEEN 1 AND 200) AND
      ("preventability" IS NULL OR length("preventability") BETWEEN 1 AND 20) AND
      ("state" IS NULL OR length("state") BETWEEN 1 AND 40) AND
      ("city" IS NULL OR length("city") BETWEEN 1 AND 120) AND
      ("locationNote" IS NULL OR length("locationNote") BETWEEN 1 AND 500) AND
      ("policeAgency" IS NULL OR length("policeAgency") BETWEEN 1 AND 200) AND
      ("policeReportNumber" IS NULL OR length("policeReportNumber") BETWEEN 1 AND 120) AND
      ("narrative" IS NULL OR length("narrative") BETWEEN 1 AND 4000) AND
      ("recordedByEmail" IS NULL OR length("recordedByEmail") BETWEEN 1 AND 200)
    ),
  CONSTRAINT "Accident_recordable_driver_name_check"
    CHECK (
      NOT (
        ("fatalities" > 0 OR "injuries" > 0 OR "towAway")
        AND "operatedOnPublicRoadInCommerce" IS NOT FALSE
        AND "excludedActivityOnly" IS NOT TRUE
      )
      OR (
        "driverNameSnapshot" IS NOT NULL
        AND length(btrim("driverNameSnapshot")) BETWEEN 1 AND 200
      )
    ),
  CONSTRAINT "Accident_recordable_location_check"
    CHECK (
      NOT (
        ("fatalities" > 0 OR "injuries" > 0 OR "towAway")
        AND "operatedOnPublicRoadInCommerce" IS NOT FALSE
        AND "excludedActivityOnly" IS NOT TRUE
      )
      OR (
        "city" IS NOT NULL AND length(btrim("city")) BETWEEN 1 AND 120
        AND "state" IS NOT NULL AND length(btrim("state")) BETWEEN 1 AND 40
      )
    )
);

CREATE UNIQUE INDEX "Accident_orgId_id_key" ON public."Accident"("orgId", "id");
CREATE UNIQUE INDEX "Accident_orgId_accidentNumber_key" ON public."Accident"("orgId", "accidentNumber");
CREATE UNIQUE INDEX "Accident_orgId_createRequestId_key" ON public."Accident"("orgId", "createRequestId");
CREATE INDEX "Accident_orgId_occurredOn_idx" ON public."Accident"("orgId", "occurredOn");
CREATE INDEX "Accident_orgId_driverId_idx" ON public."Accident"("orgId", "driverId");
CREATE INDEX "Accident_orgId_truckId_idx" ON public."Accident"("orgId", "truckId");
CREATE INDEX "Accident_orgId_trailerId_idx" ON public."Accident"("orgId", "trailerId");
CREATE INDEX "Accident_orgId_tripId_idx" ON public."Accident"("orgId", "tripId");
CREATE INDEX "Accident_orgId_loadId_idx" ON public."Accident"("orgId", "loadId");
CREATE INDEX "Accident_orgId_policeReportVersionId_idx" ON public."Accident"("orgId", "policeReportVersionId");

CREATE TABLE public."AccidentPoliceReport" (
  "id"           TEXT NOT NULL,
  "orgId"        TEXT NOT NULL,
  "accidentId"   TEXT NOT NULL,
  "docVersionId" TEXT NOT NULL,
  "attachedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AccidentPoliceReport_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AccidentPoliceReport_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AccidentPoliceReport_orgId_accidentId_fkey"
    FOREIGN KEY ("orgId", "accidentId") REFERENCES public."Accident"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AccidentPoliceReport_orgId_docVersionId_fkey"
    FOREIGN KEY ("orgId", "docVersionId") REFERENCES public."ComplianceDocVersion"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AccidentPoliceReport_orgId_id_key"
  ON public."AccidentPoliceReport"("orgId", "id");
CREATE UNIQUE INDEX "AccidentPoliceReport_orgId_accidentId_docVersionId_key"
  ON public."AccidentPoliceReport"("orgId", "accidentId", "docVersionId");
CREATE INDEX "AccidentPoliceReport_orgId_accidentId_attachedAt_idx"
  ON public."AccidentPoliceReport"("orgId", "accidentId", "attachedAt");
CREATE INDEX "AccidentPoliceReport_orgId_docVersionId_idx"
  ON public."AccidentPoliceReport"("orgId", "docVersionId");

ALTER TABLE public."AccidentPoliceReport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AccidentPoliceReport" FORCE ROW LEVEL SECURITY;
-- Report-history associations are append-only for the runtime role. Broad
-- owner default privileges may grant table DML, so the policy layer must still
-- make UPDATE/DELETE impossible even when rls_app is created after migrations.
CREATE POLICY tenant_isolation ON public."AccidentPoliceReport"
  FOR SELECT
  USING (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_insert ON public."AccidentPoliceReport"
  FOR INSERT
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."Claim" ADD COLUMN "accidentId" TEXT;
ALTER TABLE public."Claim"
  ADD CONSTRAINT "Claim_orgId_accidentId_fkey"
  FOREIGN KEY ("orgId", "accidentId") REFERENCES public."Accident"("orgId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Claim_orgId_accidentId_idx" ON public."Claim"("orgId", "accidentId");

ALTER TABLE public."Accident" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Accident" FORCE ROW LEVEL SECURITY;
-- The retained register is mutable only through insert/update + archive.
-- There is deliberately no DELETE policy for the application role.
CREATE POLICY tenant_isolation ON public."Accident"
  FOR SELECT
  USING (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_insert ON public."Accident"
  FOR INSERT
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
CREATE POLICY tenant_update ON public."Accident"
  FOR UPDATE
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

-- Defense in depth for long-lived databases where rls_app already exists.
-- Shadow databases legitimately omit that role, so keep this conditional.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    REVOKE DELETE ON public."Accident" FROM rls_app;
    REVOKE UPDATE, DELETE ON public."AccidentPoliceReport" FROM rls_app;
  END IF;
END
$$;

COMMIT;
