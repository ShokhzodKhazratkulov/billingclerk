-- SAF-3 + FLT-1 v1 + FND-2 (in-app half): the catalog widening, the truckNumber
-- authority retirement, and the alert sent-marker.
--
-- Production census immediately before this migration (Neon prod, read-only,
-- 2026-08-28): ComplianceDoc = 0, ComplianceDocVersion = 0, Truck = 3,
-- Trailer = 3, Driver = 21, Driver."truckId" NOT NULL = 3,
-- Driver."truckNumber" NOT NULL = 7. Because the compliance tables are EMPTY
-- today, the catalog re-ADD below can freely reclassify ('Org','MCCertificate')
-- and both 'Other' rows to the new 'Filing' class with no PRE-EXISTING row to
-- migrate and no ComplianceDocVersion FK (orgId, docId, docClass) to re-point.
-- R2 CORRECTION (panel F4): that does NOT make part 0's reclassification
-- UPDATE (below, "0. THE RECLASSIFICATION DATA STEP") a no-op comment — it is
-- a real, load-bearing statement that protects every row the ALREADY-DEPLOYED
-- tree-1 UI can create between this census and this migration's deploy (see
-- part 0's own header for why). "The compliance tables are EMPTY" describes
-- the census instant only, not a property this migration then assumes.
--
-- THE ONLY ROWS THIS MIGRATION CAN CHANGE are Driver rows whose free-text
-- "truckNumber" resolves EXACTLY to an ACTIVE Truck."unitNumber" in the SAME
-- org and whose "truckId" is NULL. A second, later live measurement
-- (coordinator, read-only, 2026-08-28, same production database) narrowed
-- this further: of the 7 non-null truckNumber rows, 3 resolve exactly
-- ('3','TRK-101','TRK-202') and all 3 ALREADY carry the matching truckId (the
-- mirror is already consistent for them), so part 3's UPDATE is a ZERO-ROW
-- no-op today. The remaining 4 ('2','1929921','1','2113') do not resolve to
-- any active truck in their org and are left untouched, unresolved-owner
-- items, quoted in the PR body. The FND-3 invariant
-- (QUICKMANAGE_IMPLEMENTATION_PLAN.md:471-487) holds in the amended form the
-- slice's own definition of done demands: no production row changes BEHAVIOUR
-- except the (today zero) counted truckNumber resolution.
--
-- WHY A THIRD docClass, 'Filing'. ComplianceDocVersion_expiry_required_check
-- (20260828140000/migration.sql:216-217) forces an expiry on every 'Document'
-- and ComplianceDocVersion_agreement_signed_check (:224-225) forces a signature
-- on every 'Agreement'. An MC certificate, a BOC-3 and Articles of
-- Incorporation have NEITHER: operating authority does not expire and a filing
-- receipt is not signed by the carrier. Forcing an invented expiry onto them
-- would feed the renewal queue with fiction (C-43 + C-52). Both CHECKs are
-- written in the vacuously-passing form ("docClass" <> 'X' OR ...), so 'Filing'
-- needs NO constraint edit -- it simply satisfies both. Dates stay LEGAL on a
-- Filing (a lease with a term still records one), they are merely not required.
--
-- LOCKSTEP: src/lib/compliance/compliance-catalog-lockstep.test.ts resolves the
-- LATEST migration that DEFINES ComplianceDoc_catalog_check and asserts SET
-- EQUALITY with COMPLIANCE_CATALOG. From this migration forward, THIS file is
-- that file. Never edit 20260828140000 in place (C-24, DEFECT_LOG.md:1025).
--
-- ROLLBACK: at the migration's own census instant no compliance row existed,
-- but part 0's reclassification UPDATE is REAL (panel H1/F4) and any row
-- created by the already-deployed tree-1 UI between deploy and a later
-- rollback would carry "docClass" = 'Filing' for the three demoted triples —
-- tree 1's OLD 24-triple CHECK has no 'Filing' entry at all, so re-ADDing it
-- directly would 23514 on exactly those rows. A rollback MUST therefore first
-- reverse part 0: `UPDATE public."ComplianceDoc" SET "docClass" = 'Document'
-- WHERE ("subjectType","category","docClass") IN
-- (('Driver','Other','Filing'), ('Org','MCCertificate','Filing'),
-- ('Org','Other','Filing'))` (the ON UPDATE CASCADE version FK follows
-- automatically, same as part 0), THEN DROP + re-ADD of tree 1's 24-triple
-- list, and ComplianceAlertSent drops outright.
-- The Driver."truckId" writes do NOT auto-revert; the dry-run script's
-- before-image (scripts/retire-driver-trucknumber.mjs --json) is the undo set.
-- Rollback caveat (panel L1-F4): old code (52a1503e) running on TOP of this
-- migration 500s (unhandled 23514) on a Driver/Other, Org/MCCertificate or
-- Org/Other upload, because old code still computes docClass:'Document' for
-- those three categories while the CHECK below only accepts 'Filing'. 0 rows
-- exist behind any of the three today, so this is bounded to new uploads made
-- during a rollback window, not existing data.
BEGIN;

-- BYPASSRLS preflight (panel A1 / L1-F2): "ComplianceDoc"/"Driver" are FORCE
-- RLS. If MIGRATE_DATABASE_URL is ever miswired to a NOBYPASSRLS role, the
-- data steps below (the Filing reclassification UPDATE and the truckNumber
-- UPDATE) would silently affect 0 rows instead of failing loudly — the C-1
-- "privileged/bare queries see 0 rows" twin. Copied verbatim from
-- 20260812180000_mobile_device_global_token_ownership/migration.sql:9-24.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'compliance catalog / truckNumber migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. THE CATALOG WIDENING. DROP + re-ADD, never an in-place edit of 20260828140000.
--    ComplianceDoc_subjectType_check is NOT touched: it already enumerates all
--    four subjects (20260828140000/migration.sql:75-76). Spec §0.1.
-- ---------------------------------------------------------------------------
ALTER TABLE public."ComplianceDoc"
  DROP CONSTRAINT "ComplianceDoc_catalog_check";

-- ---------------------------------------------------------------------------
-- 0. THE RECLASSIFICATION DATA STEP (panel H1 / L5-F1, P1). DEVIATION FROM
--    THE PANEL'S LITERAL PLACEMENT: the ruling said "immediately after BEGIN
--    ... and BEFORE the DROP CONSTRAINT"; measured live on local docker
--    (falsification below), running the UPDATE before the DROP fails —
--    tree-1's OLD "ComplianceDoc_catalog_check" is still ENFORCING at that
--    point and its IN-list has no 'Filing' entry at all for ANY triple, so
--    setting "docClass" = 'Filing' violates the constraint we are trying to
--    replace before we ever reach the DROP. The nearest correct placement
--    that achieves the ruling's actual intent (no row exists for the new
--    ADD CONSTRAINT below to reject) is AFTER the DROP and BEFORE the ADD:
--    no CHECK is enforcing here, so the UPDATE succeeds unconditionally, and
--    the immediately-following ADD CONSTRAINT then validates every row
--    against the NEW list, which does contain the three triples as 'Filing'.
--
--    The three triples this migration demotes to 'Filing'
--    (('Driver','Other','Document'), ('Org','MCCertificate','Document'),
--    ('Org','Other','Document')) are creatable RIGHT NOW by the already
--    DEPLOYED tree-1 UI (documents POST, requireRole admin/dispatcher) — the
--    Company tab's MC certificate slot and the Driver "Other" slot are one
--    admin click away. Re-ADDing the CHECK with no data step VALIDATES every
--    existing row and fails (23514) the instant any such row exists between
--    the census below and this deploy, wedging `_prisma_migrations` (P3009)
--    until a human repairs data and runs `migrate resolve`. This UPDATE
--    removes that wedge unconditionally: `ComplianceDocVersion_orgId_docId_
--    docClass_fkey` is ON UPDATE CASCADE (20260828140000/migration.sql:
--    208-211), so any child version follows automatically, and a version's
--    two date CHECKs (`_expiry_required_check` / `_agreement_signed_check`)
--    are both written "docClass" <> 'X' OR ..., so a Filing with an existing
--    expiry still satisfies them. Measured zero-row against prod today
--    (ComplianceDoc = 0, migration header above); kept as a real, generally
--    correct UPDATE rather than a no-op comment because it is the only thing
--    standing between a single admin click and a failed production build.
UPDATE public."ComplianceDoc"
   SET "docClass" = 'Filing',
       "updatedAt" = now()
 WHERE ("subjectType", "category", "docClass") IN (
         ('Driver', 'Other',         'Document'),
         ('Org',    'MCCertificate', 'Document'),
         ('Org',    'Other',         'Document')
       );

ALTER TABLE public."ComplianceDoc"
  ADD CONSTRAINT "ComplianceDoc_catalog_check"
  CHECK (
    ("subjectType", "category", "docClass") IN (
      -- ── Driver (21) — tree 1's list, with 'Other' moved to 'Filing' so a
      --    company/driver miscellany with no expiry is fileable at all.
      ('Driver',  'CDL',                           'Document'),
      ('Driver',  'MedicalCard',                   'Document'),
      ('Driver',  'NRCME',                         'Document'),
      ('Driver',  'DrugTestPreEmployment',         'Document'),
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
      -- ── Org (11) — SAF-3. AccidentReport is deliberately ABSENT (spec §0.10):
      --    it is SAF-6's concept and SAF-6 ships its own migration.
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
      -- ── Truck (9) — FLT-1 v1. HVUT 2290, the IRP cab card and the IFTA decal
      --    are POWER-UNIT documents (a >=55,000 lb combination is taxed on the
      --    tractor), so they appear here and NOT under Trailer. This asymmetry
      --    is the whole reason the CHECK enumerates triples.
      ('Truck',   'Registration',                  'Document'),
      ('Truck',   'AnnualInspection',              'Document'),
      ('Truck',   'Insurance',                     'Document'),
      ('Truck',   'IrpCabCard',                    'Document'),
      ('Truck',   'IftaDecal',                     'Document'),
      ('Truck',   'Form2290',                      'Document'),
      ('Truck',   'Lease',                         'Filing'),
      ('Truck',   'Title',                         'Filing'),
      ('Truck',   'Other',                         'Filing'),
      -- ── Trailer (6) — no cab card, no decal, no 2290.
      ('Trailer', 'Registration',                  'Document'),
      ('Trailer', 'AnnualInspection',              'Document'),
      ('Trailer', 'Insurance',                     'Document'),
      ('Trailer', 'Lease',                         'Filing'),
      ('Trailer', 'Title',                         'Filing'),
      ('Trailer', 'Other',                         'Filing')
    )
  );


-- ---------------------------------------------------------------------------
-- 2. FND-2's SENT MARKER. See prisma/schema.prisma's model comment for the full
--    C-48 rationale; the short version: the key carries docVersionId so a
--    renewal RE-ARMS the ladder instead of inheriting the old card's "already
--    announced" answer.
-- ---------------------------------------------------------------------------
CREATE TABLE public."ComplianceAlertSent" (
  "id"           TEXT NOT NULL,
  "orgId"        TEXT NOT NULL,
  "docVersionId" TEXT NOT NULL,
  "leadDays"     INTEGER NOT NULL,
  "sentAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ComplianceAlertSent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ComplianceAlertSent_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- COMPOSITE tenant FK: FK checks bypass row security, so a single-column FK
  -- would be satisfiable across tenants (schema:1690-1694).
  CONSTRAINT "ComplianceAlertSent_orgId_docVersionId_fkey"
    FOREIGN KEY ("orgId", "docVersionId")
    REFERENCES public."ComplianceDocVersion"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ComplianceAlertSent_leadDays_check"
    CHECK ("leadDays" >= 0 AND "leadDays" <= 365)
);

-- THE exactly-once guard (C-7 + C-48). FULL, not partial: this table has no
-- tombstone column, nothing soft-deletes, and a partial unique here would be
-- the defect rather than C-1's cure.
CREATE UNIQUE INDEX "ComplianceAlertSent_orgId_docVersionId_leadDays_key"
  ON public."ComplianceAlertSent"("orgId", "docVersionId", "leadDays");
CREATE INDEX "ComplianceAlertSent_orgId_sentAt_idx"
  ON public."ComplianceAlertSent"("orgId", "sentAt");

-- House RLS shape, copied verbatim from 20260828140000/migration.sql:282-292.
-- ONE policy, no FOR clause => FOR ALL, so rls-coverage.test.ts's inventory of
-- orgId-bearing base tables reads it the same way it reads every other tenant
-- table.
ALTER TABLE public."ComplianceAlertSent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ComplianceAlertSent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ComplianceAlertSent"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));


-- ---------------------------------------------------------------------------
-- 3. THE COUNTED truckNumber RESOLUTION (FLT-1's prerequisite).
--
-- EXACT match only, and deliberately so. Truck_orgId_unitNumber_active_key
-- (20260811160000_fleet_assets_foundation) is a PARTIAL unique WHERE
-- "archivedAt" IS NULL and it is CASE-SENSITIVE, so an ILIKE / TRIM match could
-- select two different trucks for one string and there is no rule that says
-- which one the owner meant. A near-miss is a QUESTION FOR THE OWNER, not a
-- guess: scripts/retire-driver-trucknumber.mjs lists them separately and the
-- PR body quotes the list.
--
-- LIVE MEASUREMENT (coordinator, read-only prod, 2026-08-28, AFTER this
-- migration's catalog widening was authored): 7 drivers carry a non-null
-- truckNumber. 3 resolve EXACTLY to an active Truck in their org ('3',
-- 'TRK-101', 'TRK-202') and all 3 ALREADY have "truckId" set to that same
-- truck — the mirror is already consistent, so this UPDATE is a ZERO-ROW
-- no-op against production today. The remaining 4 ('2', '1929921', '1',
-- '2113') do not resolve to any active truck in their org and are left on
-- the deprecated column as owner items (scripts/retire-driver-trucknumber.mjs
-- lists D. UNRESOLVED). The UPDATE stays exactly as specified below (guarded
-- by "truckId" IS NULL, idempotent) because it is the general mechanism the
-- FND-3 invariant depends on, not a one-time patch for today's 7 rows.
--
-- The org predicate is EXPLICIT. This migration runs as neondb_owner, which
-- BYPASSES row security, so nothing but this join condition prevents a driver
-- in org A from being linked to a truck in org B (C-1: "bare queries under RLS
-- see 0 rows" has an evil twin -- privileged queries see ALL rows).
--
-- Only rows with "truckId" IS NULL are touched: an existing link is the
-- canonical authority and always wins.
--
-- TWO MORE PREDICATES (panel A2 / L1-F1): `Driver_orgId_truckId_active_key`
-- (20260812204500_driver_equipment_assignment/migration.sql:29-31) is a
-- partial unique on ("orgId","truckId") WHERE "truckId" IS NOT NULL AND
-- "status" <> 'Inactive' — one truck per ACTIVE driver. This UPDATE joins
-- purely on (org, unitNumber) and never checked that constraint, so two
-- collision shapes can raise 23505 and fail the whole migration: (i) an
-- active driver X is already linked (truckId = t.id) while active driver Y
-- still carries the legacy text equal to t.unitNumber with truckId NULL —
-- linking Y too collides with X's row; (ii) two different active drivers both
-- carry the same legacy truckNumber text with no active truck link — only one
-- of them may legitimately claim the truck once it exists, and the UPDATE has
-- no rule for which. Both predicates below make the UPDATE inert on either
-- shape instead of raising; scripts/retire-driver-trucknumber.mjs mirrors them
-- as set "F. BLOCKED".
-- ---------------------------------------------------------------------------
UPDATE public."Driver" AS d
   SET "truckId" = t."id",
       -- Re-assert the mirror in the same statement so the invariant
       -- (truckNumber = the linked truck's unitNumber) holds byte-for-byte
       -- from the moment the link exists. Exact match makes this a no-op
       -- today; it is here so the invariant is written down as SQL, not as a
       -- hope about the matching rule.
       "truckNumber" = t."unitNumber",
       "updatedAt" = now()
  FROM public."Truck" AS t
 WHERE d."truckId" IS NULL
   AND d."truckNumber" IS NOT NULL
   AND t."orgId" = d."orgId"
   AND t."archivedAt" IS NULL
   AND t."unitNumber" = d."truckNumber"
   -- (i) no OTHER active driver already holds this truck.
   AND NOT EXISTS (
         SELECT 1 FROM public."Driver" o
          WHERE o."orgId" = d."orgId"
            AND o."truckId" = t."id"
            AND o."status" <> 'Inactive'
            AND o."id" <> d."id"
       )
   -- (ii) d is Inactive, OR d is the ONLY active driver still claiming this
   --      unitNumber as free text with no truckId (no duplicate claimants).
   AND (
         d."status" = 'Inactive'
         OR (
              SELECT count(*) FROM public."Driver" o2
               WHERE o2."orgId" = d."orgId"
                 AND o2."truckNumber" = d."truckNumber"
                 AND o2."truckId" IS NULL
                 AND o2."status" <> 'Inactive'
            ) = 1
       );

COMMIT;
