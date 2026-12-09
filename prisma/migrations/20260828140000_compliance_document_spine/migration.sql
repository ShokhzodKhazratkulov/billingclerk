-- FND-1 / SAF-1: the compliance document spine.
--
-- Two new tenant-owned tables. Purely additive: nothing existing references them,
-- no existing row is touched, and no existing column changes type or nullability.
-- Production census immediately before this migration (Neon prod, read-only,
-- 2026-08-28): DriverDocument = 0 rows, Driver = 21, Driver."licenseExpiration"
-- NOT NULL = 0, Truck = 3, Trailer = 3. The FND-3 invariant therefore holds
-- literally: ZERO production rows change behaviour on deploy.
--
-- Mirrors 20260811160000_fleet_assets_foundation (hand-written multi-table
-- migration in BEGIN/COMMIT, partial unique indexes, RLS trio) and
-- 20260824170000_trip_planning_candidates (CHECK style, additive-expansion
-- rollback note).
--
-- WHY THE DRIVER FK IS RESTRICT AND NOT CASCADE (F-1, binding).
-- DriverDocument copied `onDelete: Cascade` (prisma/schema.prisma:2415) because
-- documents were treated as profile data. A DQ file is not profile data, it is
-- RETENTION: on a DOT audit the auditor asks for the med card that covered the
-- period under review. Under Cascade, a driver with no load or settlement
-- history -- the only kind the drivers DELETE route lets through today
-- (src/app/api/drivers/route.ts:296-303) -- could be deleted and take the entire
-- DQ file with them, and once SAF-4b exists that includes the
-- DamageChargebackAuthorization that authorised a live DeductionPlan. So the
-- Driver FK is RESTRICT and drivers retire by TOMBSTONE (status = 'Inactive').
-- Truck and Trailer are Restrict for the standing equipment rule
-- (prisma/schema.prisma:592-593). The refusal is surfaced as an explicit 409
-- through isFkViolation (src/lib/prisma-errors.ts:53-57), never a surprise 500 --
-- C-28 (docs/DEFECT_LOG.md:1239) -- and
-- compliance-driver-delete-restrict.db.test.ts asserts it.
--
-- WHY THE CATALOG CHECK ENUMERATES TRIPLES, NOT TWO INDEPENDENT LISTS.
-- 'W9' is a driver AGREEMENT and (from SAF-3) an org DOCUMENT; 'Other' appears
-- under both subjects. A category->docClass map is therefore unrepresentable and
-- two independent CHECKs would admit ('Org','CDL','Agreement'). The constraint
-- enumerates the allowed (subjectType, category, docClass) TRIPLES, mirroring
-- src/lib/compliance/catalog.ts exactly; compliance-catalog-lockstep.test.ts
-- parses THIS FILE and asserts set equality (C-24, docs/DEFECT_LOG.md:1025).
-- SAF-3 and FLT-1 widen it by DROP + re-ADD in their own migrations, never by an
-- in-place edit of this file.
--
-- ROLLBACK: before any row exists, drop both tables after reverting readers.
-- Once rows exist, export first -- these rows ARE the retention artefact.
BEGIN;

CREATE TABLE public."ComplianceDoc" (
  "id"          TEXT NOT NULL,
  "orgId"       TEXT NOT NULL,
  "subjectType" TEXT NOT NULL,
  "driverId"    TEXT,
  "truckId"     TEXT,
  "trailerId"   TEXT,
  "docClass"    TEXT NOT NULL,
  "category"    TEXT NOT NULL,
  -- THE tombstone, and the only one -- see "Truck"."archivedAt"
  -- (prisma/schema.prisma:1718-1726).
  "archivedAt"  TIMESTAMP(3),
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ComplianceDoc_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ComplianceDoc_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- F-1. Restrict, not Cascade: see the header.
  CONSTRAINT "ComplianceDoc_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ComplianceDoc_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ComplianceDoc_orgId_trailerId_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  CONSTRAINT "ComplianceDoc_subjectType_check"
    CHECK ("subjectType" IN ('Driver', 'Truck', 'Trailer', 'Org')),

  -- Exactly-one-of. For an Org row all three unit FKs are NULL, so every
  -- composite FK above is vacuously satisfied (PostgreSQL MATCH SIMPLE) and THIS
  -- constraint is the only thing between "a company document" and an orphan row.
  -- compliance-subject-check.db.test.ts attempts all invalid shapes and asserts
  -- the DATABASE rejects each one, not zod.
  CONSTRAINT "ComplianceDoc_subject_check"
    CHECK (
      ("subjectType" = 'Driver'  AND "driverId"  IS NOT NULL AND "truckId" IS NULL     AND "trailerId" IS NULL) OR
      ("subjectType" = 'Truck'   AND "truckId"   IS NOT NULL AND "driverId" IS NULL    AND "trailerId" IS NULL) OR
      ("subjectType" = 'Trailer' AND "trailerId" IS NOT NULL AND "driverId" IS NULL    AND "truckId"   IS NULL) OR
      ("subjectType" = 'Org'     AND "driverId"  IS NULL     AND "truckId"  IS NULL    AND "trailerId" IS NULL)
    ),

  -- The closed vocabulary, as (subjectType, category, docClass) triples. Mirrors
  -- src/lib/compliance/catalog.ts CATALOG_TRIPLES exactly. Widened by SAF-3
  -- (Org registrations) and FLT-1 (unit categories) via DROP + re-ADD.
  CONSTRAINT "ComplianceDoc_catalog_check"
    CHECK (
      ("subjectType", "category", "docClass") IN (
        ('Driver', 'CDL',                          'Document'),
        ('Driver', 'MedicalCard',                  'Document'),
        ('Driver', 'NRCME',                        'Document'),
        ('Driver', 'DrugTestPreEmployment',        'Document'),
        ('Driver', 'MVR',                          'Document'),
        ('Driver', 'ClearinghouseQuery',           'Document'),
        ('Driver', 'PSP',                          'Document'),
        ('Driver', 'Insurance',                    'Document'),
        ('Driver', 'Immigration',                  'Document'),
        ('Driver', 'Other',                        'Document'),
        ('Driver', 'EmploymentApplication',        'Agreement'),
        ('Driver', 'HosAgreement',                 'Agreement'),
        ('Driver', 'MvrConsent',                   'Agreement'),
        ('Driver', 'ClearinghouseConsent',         'Agreement'),
        ('Driver', 'PspConsent',                   'Agreement'),
        ('Driver', 'CertificationOfViolations',    'Agreement'),
        ('Driver', 'DirectDeposit',                'Agreement'),
        ('Driver', 'W9',                           'Agreement'),
        ('Driver', 'IcAgreement',                  'Agreement'),
        ('Driver', 'DrugAlcoholPolicyAck',         'Agreement'),
        ('Driver', 'DamageChargebackAuthorization','Agreement'),
        ('Org',    'MCCertificate',                'Document'),
        ('Org',    'InsuranceCertificate',         'Document'),
        ('Org',    'Other',                        'Document')
      )
    ),

  CONSTRAINT "ComplianceDoc_text_check"
    CHECK (
      length("subjectType") BETWEEN 1 AND 20 AND
      length("category")    BETWEEN 1 AND 60 AND
      length("docClass")    BETWEEN 1 AND 20
    )
);

-- Composite tenant key: ComplianceDocVersion references ("orgId","id") rather
-- than "id" alone. PostgreSQL FK checks always run with row security DISABLED,
-- so a single-column FK would be satisfiable ACROSS tenants -- the rationale
-- stated at prisma/schema.prisma:1690-1694 and
-- prisma/migrations/20260811160000_fleet_assets_foundation/migration.sql:12-21.
CREATE UNIQUE INDEX "ComplianceDoc_orgId_id_key"
  ON public."ComplianceDoc"("orgId", "id");

-- Carries docClass into the child FK so "a Document version must have an expiry"
-- is a single-table CHECK on ComplianceDocVersion rather than an app-layer
-- promise plus a test. Trivially unique: it is a superset of the primary key.
CREATE UNIQUE INDEX "ComplianceDoc_orgId_id_docClass_key"
  ON public."ComplianceDoc"("orgId", "id", "docClass");

-- C-1 (docs/DEFECT_LOG.md:24). PARTIAL, not full: a full unique on a
-- soft-delete table lets an ARCHIVED slot burn its category forever -- the same
-- bug as Settlement voided-reissue and the Truck unit-number case
-- (prisma/migrations/20260811160000_fleet_assets_foundation/migration.sql:79-91).
-- BOTH predicates are required on every one of these: the subject predicate
-- because the id columns are nullable and NULLs do not collide, and the
-- archivedAt predicate because the row soft-deletes.
CREATE UNIQUE INDEX "ComplianceDoc_driver_category_active_key"
  ON public."ComplianceDoc"("orgId", "driverId", "category")
  WHERE "archivedAt" IS NULL AND "subjectType" = 'Driver';
CREATE UNIQUE INDEX "ComplianceDoc_truck_category_active_key"
  ON public."ComplianceDoc"("orgId", "truckId", "category")
  WHERE "archivedAt" IS NULL AND "subjectType" = 'Truck';
CREATE UNIQUE INDEX "ComplianceDoc_trailer_category_active_key"
  ON public."ComplianceDoc"("orgId", "trailerId", "category")
  WHERE "archivedAt" IS NULL AND "subjectType" = 'Trailer';
CREATE UNIQUE INDEX "ComplianceDoc_org_category_active_key"
  ON public."ComplianceDoc"("orgId", "category")
  WHERE "archivedAt" IS NULL AND "subjectType" = 'Org';

CREATE INDEX "ComplianceDoc_orgId_subjectType_category_idx"
  ON public."ComplianceDoc"("orgId", "subjectType", "category");
CREATE INDEX "ComplianceDoc_orgId_driverId_idx"
  ON public."ComplianceDoc"("orgId", "driverId");
CREATE INDEX "ComplianceDoc_orgId_truckId_idx"
  ON public."ComplianceDoc"("orgId", "truckId");
CREATE INDEX "ComplianceDoc_orgId_trailerId_idx"
  ON public."ComplianceDoc"("orgId", "trailerId");

CREATE TABLE public."ComplianceDocVersion" (
  "id"               TEXT NOT NULL,
  "orgId"            TEXT NOT NULL,
  "docId"            TEXT NOT NULL,
  -- Denormalised from the parent slot and carried IN the parent FK below, so the
  -- expiry rule is a database guarantee. Never written by hand: write.ts copies
  -- it off the slot inside the same transaction and the FK refuses a mismatch.
  "docClass"         TEXT NOT NULL,
  "issuedOn"         TIMESTAMP(3),
  "expiresOn"        TIMESTAMP(3),
  "signedOn"         TIMESTAMP(3),
  -- R2 object key, SERVER-MINTED only (audit #1: row-scope is not pointer-scope,
  -- src/lib/storage.ts:146-166). Never accepted from a client payload.
  "fileKey"          TEXT,
  "filename"         TEXT,
  "documentNumber"   TEXT,
  "issuingAuthority" TEXT,
  "cdlClass"         TEXT,
  "cdlEndorsements"  TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "notes"            TEXT,
  -- Tombstone: NULL = the CURRENT version. A lookup, not a sort.
  "supersededAt"     TIMESTAMP(3),
  -- Snapshotted from the session at write time (org.email), the AuditLog.userEmail
  -- convention -- never a *ByUserId column resolved to a name later (D-9).
  "recordedByEmail"  TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ComplianceDocVersion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ComplianceDocVersion_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Cascade is correct HERE and Restrict is correct on the subject FKs: a version
  -- has no independent existence, and the slot is what Restrict protects.
  CONSTRAINT "ComplianceDocVersion_orgId_docId_docClass_fkey"
    FOREIGN KEY ("orgId", "docId", "docClass")
    REFERENCES public."ComplianceDoc"("orgId", "id", "docClass")
    ON DELETE CASCADE ON UPDATE CASCADE,

  -- The rule the plan called cross-table and therefore unenforceable
  -- (QUICKMANAGE_IMPLEMENTATION_PLAN.md:262-263). Carrying docClass in the FK
  -- makes it single-table, so it is a DATABASE guarantee, not a comment.
  CONSTRAINT "ComplianceDocVersion_expiry_required_check"
    CHECK ("docClass" <> 'Document' OR "expiresOn" IS NOT NULL),

  -- An Agreement is evidence of a SIGNATURE, so a signature date is required.
  -- Expiry on an Agreement is OPTIONAL, not forbidden: a time-boxed
  -- Clearinghouse limited-query consent and the (FMCSA-rescinded-but-optional)
  -- annual Certification of Violations both legitimately carry one. The
  -- symmetric twin of expiry_required_check above.
  CONSTRAINT "ComplianceDocVersion_agreement_signed_check"
    CHECK ("docClass" <> 'Agreement' OR "signedOn" IS NOT NULL),

  CONSTRAINT "ComplianceDocVersion_cdlClass_check"
    CHECK ("cdlClass" IS NULL OR "cdlClass" IN ('A', 'B', 'C')),
  -- Mirrors CDL_ENDORSEMENTS in src/lib/compliance/catalog.ts; asserted by the
  -- same lockstep test that parses the catalog CHECK above.
  CONSTRAINT "ComplianceDocVersion_endorsements_check"
    CHECK ("cdlEndorsements" <@ ARRAY['H','N','T','P','S','X']::TEXT[]),

  CONSTRAINT "ComplianceDocVersion_text_check"
    CHECK (
      length("docClass") BETWEEN 1 AND 20 AND
      ("fileKey"          IS NULL OR length("fileKey")          BETWEEN 1 AND 500) AND
      ("filename"         IS NULL OR length("filename")         BETWEEN 1 AND 300) AND
      ("documentNumber"   IS NULL OR length("documentNumber")   BETWEEN 1 AND 120) AND
      ("issuingAuthority" IS NULL OR length("issuingAuthority") BETWEEN 1 AND 120) AND
      ("notes"            IS NULL OR length("notes")            BETWEEN 1 AND 2000) AND
      ("recordedByEmail"  IS NULL OR length("recordedByEmail")  BETWEEN 1 AND 200)
    )
);

CREATE UNIQUE INDEX "ComplianceDocVersion_orgId_id_key"
  ON public."ComplianceDocVersion"("orgId", "id");

-- THE current-version guarantee. Makes "which med card is live" a LOOKUP
-- (supersededAt IS NULL) rather than an ORDER BY that two surfaces can spell
-- differently. Partial for the same C-1 reason as the slot indexes: a superseded
-- version must not block the next one.
CREATE UNIQUE INDEX "ComplianceDocVersion_doc_current_key"
  ON public."ComplianceDocVersion"("orgId", "docId")
  WHERE "supersededAt" IS NULL;

CREATE INDEX "ComplianceDocVersion_orgId_docId_expiresOn_idx"
  ON public."ComplianceDocVersion"("orgId", "docId", "expiresOn");
CREATE INDEX "ComplianceDocVersion_orgId_expiresOn_idx"
  ON public."ComplianceDocVersion"("orgId", "expiresOn");
CREATE INDEX "ComplianceDocVersion_orgId_docId_supersededAt_idx"
  ON public."ComplianceDocVersion"("orgId", "docId", "supersededAt");

-- ---------------------------------------------------------------------------
-- ENABLE + FORCE + tenant_isolation, house shape, copied verbatim from
-- 20260811160000_fleet_assets_foundation:170-183 (which copied it from
-- 20260806010000_pti_dvir_foundation).
--
-- ONE policy with no FOR clause = FOR ALL, so SELECT / INSERT / UPDATE / DELETE
-- are all governed by the same predicate. This is deliberate and is NOT the
-- place to express "archive, never delete":
--   * rls-coverage.test.ts inventories every orgId-bearing base table and asserts
--     FORCE plus a tenant_isolation policy; four per-command policies would be a
--     deviation the coverage guard cannot read.
--   * A DELETE policy that refuses would make a hard delete a silent 0-row no-op,
--     which is C-2 upside down -- the caller would be told it worked.
-- The archive-only rule is therefore enforced where it can RETURN something: no
-- DELETE handler exists on any compliance route (PATCH archive only), and
-- compliance-no-delete.test.ts scans src/ (comments and strings stripped) for a
-- complianceDoc/complianceDocVersion delete/deleteMany call and fails on one.
-- ---------------------------------------------------------------------------
ALTER TABLE public."ComplianceDoc" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ComplianceDoc" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ComplianceDoc"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."ComplianceDocVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ComplianceDocVersion" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ComplianceDocVersion"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
