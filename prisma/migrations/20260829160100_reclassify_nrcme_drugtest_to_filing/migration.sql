-- Reclassify ('Driver','NRCME') and ('Driver','DrugTestPreEmployment') from
-- 'Document' to 'Filing'. Follow-up to the tree-2 panel's deferred item
-- (ADJUDICATION-t2 L4-F6): "WHY A THIRD docClass, 'Filing'"
-- (20260828180000/migration.sql:32-41) applied a third time. DEFECT_LOG C-64
-- (D-2026-0829-3): a schema CHECK enforces a lifecycle assumption per CLASS,
-- and a category was put in that class by its LABEL ("it's a document") not
-- by whether any rule actually re-issues it.
--
-- WHY, corrected regulatory basis (panel L4, replacing an earlier "never
-- renews" draft that overstated the case). ComplianceDocVersion_expiry_
-- required_check (20260828140000/migration.sql:216-217) forces an expiry on
-- every 'Document'. The NRCME slot is the note that the examiner who
-- performed the exam was listed on the National Registry AT THE TIME of that
-- exam (§391.23(m)(2)) -- it is re-done for EACH new medical examiner's
-- certificate and retained per §391.51(d)(8), but the note itself carries no
-- expiry of its own; the driver's separate MedicalCard slot is what carries
-- the renewal cycle. The pre-employment drug test (§382.301) is ONCE PER
-- HIRE, not a recurring obligation. Neither category has a date that a
-- REQUIRED-expiry CHECK can honestly demand, so requiring one made both
-- UNFILEABLE without inventing a date -- the same defect tree 2 fixed for
-- MCCertificate/BOC-3/Articles of Incorporation. 'Filing' is a strict
-- WIDENING: both shipped CHECKs are written "docClass" <> 'X' OR ..., so
-- 'Filing' satisfies them vacuously with no constraint edit; a date stays
-- LEGAL on a Filing (an NRCME exam date, a drug-test collection date) and
-- dq-status.ts / compliance-expiring.ts branch on the date VALUE, never the
-- class, so a dated row still alerts.
--
-- LEAD DAYS UNCHANGED (panel ruling F3, reversing an earlier draft that also
-- zeroed them): NRCME stays leadDays 45, DrugTestPreEmployment stays leadDays
-- 30 in catalog.ts. A Filing's lead days apply only when a row IS dated, so a
-- tenant who records a date keeps exactly today's alert behavior (zero
-- behavior change) while an undated row -- previously impossible to file at
-- all -- becomes fileable. A dated row alerts at the org's resolved lead
-- (default 45/30, or the org's `compliance.leadDaysByCategory` override),
-- unchanged by this migration.
--
-- Production census, read-only against Neon prod, ~07:40 ET 2026-08-29:
-- ComplianceDoc = 0, ComplianceDocVersion = 0, ComplianceDoc rows in
-- NRCME/DrugTestPreEmployment = 0. This UPDATE therefore moves ZERO rows
-- today -- kept as a real, load-bearing statement (not a no-op comment,
-- 20260828180000's part-0 header) because it is the only thing standing
-- between a single admin upload of either category and a failed production
-- build the instant a pre-existing 'Document' row exists when the CHECK is
-- re-ADDed.
--
-- LOCKSTEP: compliance-catalog-lockstep.test.ts resolves the LATEST migration
-- that DEFINES ComplianceDoc_catalog_check and asserts set equality with
-- COMPLIANCE_CATALOG. From this migration forward, THIS file is that file.
-- Never edit 20260828140000 or 20260828180000 in place (C-24, docs/
-- DEFECT_LOG.md, heading "C-24 · A closed vocabulary doubles as a SIGN
-- discriminator, so a new member silently inverts behavior" -- cite the
-- heading, not a line number: an earlier draft of this comment cited :1025,
-- which was already wrong; the heading is at :1083 today).
--
-- ROLLBACK (panel L1 P2, MEASURED NOT EXECUTABLE AS FIRST WRITTEN): an
-- earlier draft of this note said "reverse the UPDATE to 'Document' first,
-- then DROP + re-ADD the old CHECK" -- run against a real disposable db, step
-- 1 alone FAILS: the INSTALLED CHECK at that point only admits the 'Filing'
-- triples for these two categories, so `UPDATE ... SET "docClass" =
-- 'Document'` violates ComplianceDoc_catalog_check (23514) before the
-- rollback even reaches the DROP. And even past that, CASCADE-ing an
-- UNDATED NRCME/DrugTest version to 'Document' violates
-- ComplianceDocVersion_expiry_required_check -- a rollback cannot invent a
-- date the operator never recorded. The EXECUTABLE order:
--   1. `ALTER TABLE public."ComplianceDoc" DROP CONSTRAINT
--      "ComplianceDoc_catalog_check";` -- nothing enforces yet, so the next
--      steps cannot 23514.
--   2. Every UNDATED current version of a ('Driver','NRCME','Filing') or
--      ('Driver','DrugTestPreEmployment','Filing') slot must be given an
--      `expiresOn` by the operator (there is no rule to invent one from) or
--      have its slot DELETED (`archivedAt` alone does NOT exempt it --
--      MEASURED live: ComplianceDocVersion_expiry_required_check fires on
--      the CASCADE-updated version regardless of the parent slot's
--      archivedAt, because the CHECK is on the version row, not the slot's
--      tombstone; a genuine DELETE removes the row and its version cascades
--      via ComplianceDocVersion_orgId_docId_docClass_fkey ... ON DELETE
--      CASCADE, which is what actually exempts it) -- the old 'Document'
--      class REQUIRES a date, and a rollback cannot manufacture one that
--      was never recorded.
--   3. `UPDATE public."ComplianceDoc" SET "docClass" = 'Document', "updatedAt"
--      = now() WHERE ("subjectType","category","docClass") IN
--      (('Driver','NRCME','Filing'), ('Driver','DrugTestPreEmployment',
--      'Filing'));` -- the version FK's ON UPDATE CASCADE follows
--      automatically; by now every remaining row either has the date step 2
--      supplied, or was deleted by step 2 and is simply absent from this
--      UPDATE's target set.
--   4. Re-ADD 20260828180000's 47-triple list (DROP + re-ADD, never an
--      in-place edit).
BEGIN;

-- BYPASSRLS preflight, copied verbatim in spirit from
-- 20260828180000/migration.sql:76-89.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'NRCME/DrugTestPreEmployment reclassification migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- DROP -> UPDATE -> ADD, the house order (20260828180000's own falsification:
-- running the UPDATE before the DROP fails, because the OLD CHECK is still
-- enforcing and has no 'Filing' entry for either triple).
-- ---------------------------------------------------------------------------
ALTER TABLE public."ComplianceDoc"
  DROP CONSTRAINT "ComplianceDoc_catalog_check";

-- Zero rows today (census above); real and load-bearing (see header). The
-- child ComplianceDocVersion follows through
-- ComplianceDocVersion_orgId_docId_docClass_fkey ... ON UPDATE CASCADE
-- (20260828140000/migration.sql:208-211); both version date-CHECKs are
-- written "docClass" <> 'X' OR ..., so an existing expiresOn on either
-- reclassified row stays legal.
UPDATE public."ComplianceDoc"
   SET "docClass" = 'Filing',
       "updatedAt" = now()
 WHERE ("subjectType", "category", "docClass") IN (
         ('Driver', 'NRCME',                 'Document'),
         ('Driver', 'DrugTestPreEmployment', 'Document')
       );

ALTER TABLE public."ComplianceDoc"
  ADD CONSTRAINT "ComplianceDoc_catalog_check"
  CHECK (
    ("subjectType", "category", "docClass") IN (
      -- ── Driver (21) — NRCME and DrugTestPreEmployment move to 'Filing'
      --    in this migration, 'Other' already moved to 'Filing' in 20260828180000.
      ('Driver',  'CDL',                           'Document'),
      ('Driver',  'MedicalCard',                   'Document'),
      ('Driver',  'NRCME',                         'Filing'),
      ('Driver',  'DrugTestPreEmployment',         'Filing'),
      ('Driver',  'MVR',                           'Document'),
      ('Driver',  'ClearinghouseQuery',            'Document'),
      ('Driver',  'PSP',                           'Document'),
      ('Driver',  'Insurance',                     'Document'),
      ('Driver',  'Immigration',                   'Document'),
      ('Driver',  'Other',                         'Filing'),
      ('Driver',  'EmploymentApplication',         'Agreement'),
      ('Driver',  'HosAgreement',                  'Agreement'),
      ('Driver',  'MvrConsent',                    'Agreement'),
      ('Driver',  'ClearinghouseConsent',          'Agreement'),
      ('Driver',  'PspConsent',                    'Agreement'),
      ('Driver',  'CertificationOfViolations',     'Agreement'),
      ('Driver',  'DirectDeposit',                 'Agreement'),
      ('Driver',  'W9',                            'Agreement'),
      ('Driver',  'IcAgreement',                   'Agreement'),
      ('Driver',  'DrugAlcoholPolicyAck',          'Agreement'),
      ('Driver',  'DamageChargebackAuthorization', 'Agreement'),
      -- ── Org (11) — unchanged from 20260828180000.
      ('Org',     'UCR',                           'Document'),
      ('Org',     'HVUT2290',                      'Document'),
      ('Org',     'MCS150',                        'Document'),
      ('Org',     'IRP',                           'Document'),
      ('Org',     'IFTALicense',                   'Document'),
      ('Org',     'InsuranceCertificate',          'Document'),
      ('Org',     'MCCertificate',                 'Filing'),
      ('Org',     'BOC3',                          'Filing'),
      ('Org',     'ArticlesOfIncorporation',       'Filing'),
      ('Org',     'Other',                         'Filing'),
      ('Org',     'W9',                            'Agreement'),
      -- ── Truck (9) — unchanged from 20260828180000.
      ('Truck',   'Registration',                  'Document'),
      ('Truck',   'AnnualInspection',              'Document'),
      ('Truck',   'Insurance',                     'Document'),
      ('Truck',   'IrpCabCard',                    'Document'),
      ('Truck',   'IftaDecal',                     'Document'),
      ('Truck',   'Form2290',                      'Document'),
      ('Truck',   'Lease',                         'Filing'),
      ('Truck',   'Title',                         'Filing'),
      ('Truck',   'Other',                         'Filing'),
      -- ── Trailer (6) — unchanged from 20260828180000.
      ('Trailer', 'Registration',                  'Document'),
      ('Trailer', 'AnnualInspection',              'Document'),
      ('Trailer', 'Insurance',                     'Document'),
      ('Trailer', 'Lease',                         'Filing'),
      ('Trailer', 'Title',                         'Filing'),
      ('Trailer', 'Other',                         'Filing')
    )
  );

COMMIT;
