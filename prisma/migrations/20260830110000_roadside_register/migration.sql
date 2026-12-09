-- SAF-5 v1: the roadside inspection + violation register.
--
-- Two new tenant-owned tables. Purely ADDITIVE: nothing existing references
-- them, no existing row is touched, no existing column changes type or
-- nullability, nothing is dropped or renamed. Production census immediately
-- before this migration (Neon prod, read-only, coordinator, 2026-08-29 21:20
-- ET): Driver = 21 (16 Active), Truck = 3, Trailer = 3, Trip = 5, Load = 1686,
-- _prisma_migrations = 105 finished. No roadside table exists, so its row
-- count is 0 by construction and the FND-3 invariant holds literally: ZERO
-- production rows change behaviour on deploy. Being ADD-only, DEFECT_LOG C-65's
-- expand/contract window does not apply (see ARCH-SPEC-tree2 §2.2).
--
-- Mirrors 20260828140000_compliance_document_spine (two-table hand-written
-- migration in BEGIN/COMMIT, composite tenant FKs, partial unique, CHECK style,
-- RLS trio copied verbatim) and 20260821220000_trip_settlement_integration:57-64
-- (the PostgreSQL 15 column-list SET NULL form).
--
-- WHY driverId / coDriverId / truckId / trailerId ARE RESTRICT (C-28, F-1's
-- rule applied to a second retention table). A roadside inspection report is
-- what a DOT auditor asks for; a driver deletion must not take it along. The
-- drivers DELETE route already maps an FK RESTRICT to an explicit 409 through
-- isFkViolation (src/lib/prisma-errors.ts:53-57; src/app/api/drivers/
-- route.ts:299-306, text widened in this PR to name roadside history) and
-- roadside-blocks-driver-delete.db.test.ts asserts the wording. Truck/Trailer
-- have NO delete route (src/app/api/fleet/route.ts:12-14), so their Restrict
-- is asserted at the database (raw DELETE -> 23503) by the same test.
--
-- WHY tripId / loadId ARE COLUMN-LIST SET NULL. A Trip or Load is CONTEXT for
-- the report, not the retention artefact. Cascade would delete DOT evidence
-- with a load; Restrict would make this table the first to block a load
-- delete on a path that maps no FK refusal (DEFECT_LOG C-28). A bare
-- `ON DELETE SET NULL` on a composite (orgId, x) key nulls EVERY column of the
-- key, orgId included, and raises 23502. PostgreSQL 15's column-list form
-- clears only the pointer. Prisma cannot emit it (schema:1271-1274), so it is
-- written by hand here and roadside-set-null-column-list.test.ts parses THIS
-- FILE for the column list; roadside-trip-set-null.db.test.ts performs one
-- LIVE trip delete.
--
-- WHY outOfService / totalFineCents ARE COLUMNS AT ALL. They are server-derived
-- (src/lib/roadside/derive.ts) and could be computed on read; they are stored
-- so the register LIST is one indexed query per org and so the DB can carry
-- RoadsideInspection_rollup_check. They are refused on the wire and recomputed
-- under the inspection row's FOR UPDATE on every violation write (C-2, C-57).
--
-- LOCKSTEP: src/lib/roadside/roadside-lockstep.test.ts resolves the LATEST
-- migration that DEFINES each CHECK below (the compliance-catalog-lockstep
-- resolver shape) and asserts set equality with src/lib/roadside/vocabulary.ts
-- for: level 1..8, DRIVERLESS_LEVELS = {5}, unitType, status, and the
-- inspectionTime pattern text (C-24). Widen by DROP + re-ADD in a NEW
-- migration, never by editing this file.
--
-- ROLLBACK: before any row exists, DROP both tables after reverting readers
-- (violations first, then inspections — the child FK is CASCADE either way).
-- Once rows exist, export first: these rows ARE the retention artefact.
BEGIN;

-- BYPASSRLS preflight (house pattern, 20260828180000/migration.sql:70-89 and
-- 20260829160000/migration.sql:95-116). No data step below reads a FORCE-RLS
-- table, so this guards nothing TODAY — it is here so the file keeps the
-- house shape and a future data step appended to it cannot silently affect 0
-- rows under a NOBYPASSRLS role (C-1's "bare queries see 0 rows" twin).
-- NOTE (measured 2026-08-29, PR #436): under `prisma migrate deploy` a RAISE's
-- text does NOT reach the build log; on-call runs the check by hand.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'roadside register migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."RoadsideInspection" (
  "id"                TEXT NOT NULL,
  "orgId"             TEXT NOT NULL,
  "reportNumber"      TEXT NOT NULL,
  -- Day-grain, UTC midnight (date-utils.ts only).
  "inspectionDate"    TIMESTAMP(3) NOT NULL,
  -- The LOCAL CLOCK AS WRITTEN on the paper report: "HH:MM", a string, never
  -- a timestamp (see the Prisma model comment). Display only.
  "inspectionTime"    TEXT,
  "level"             INTEGER NOT NULL,
  "state"             TEXT,
  "city"              TEXT,
  "locationNote"      TEXT,
  "driverId"          TEXT,
  "coDriverId"        TEXT,
  "truckId"           TEXT,
  "trailerId"         TEXT,
  "tripId"            TEXT,
  "loadId"            TEXT,
  -- SERVER-DERIVED from RoadsideViolation (derive.ts). Refused on the wire.
  "outOfService"      BOOLEAN NOT NULL DEFAULT false,
  "totalFineCents"    INTEGER NOT NULL DEFAULT 0,
  "status"            TEXT NOT NULL DEFAULT 'Open',
  "correctedAt"       TIMESTAMP(3),
  -- Session email snapshot at certify time (D-9 convention), never a user id.
  "certifiedByEmail"  TEXT,
  "certificationNote" TEXT,
  -- R2 object key, SERVER-MINTED only (documents/roadside-reports/<orgId>/…).
  "reportFileKey"     TEXT,
  "reportFilename"    TEXT,
  -- THE tombstone, and the only one ("Truck"."archivedAt" pattern).
  "archivedAt"        TIMESTAMP(3),
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "RoadsideInspection_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RoadsideInspection_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Retention: Restrict, not Cascade (header).
  CONSTRAINT "RoadsideInspection_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RoadsideInspection_orgId_coDriverId_fkey"
    FOREIGN KEY ("orgId", "coDriverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RoadsideInspection_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RoadsideInspection_orgId_trailerId_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Context, not retention: PostgreSQL 15 column-list SET NULL clears ONLY
  -- the pointer; orgId (NOT NULL) is never touched (header; C-28).
  CONSTRAINT "RoadsideInspection_orgId_tripId_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE SET NULL ("tripId") ON UPDATE CASCADE,
  CONSTRAINT "RoadsideInspection_orgId_loadId_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")
    ON DELETE SET NULL ("loadId") ON UPDATE CASCADE,

  -- FMCSA inspection levels. Mirrors ROADSIDE_LEVELS in vocabulary.ts.
  CONSTRAINT "RoadsideInspection_level_check"
    CHECK ("level" >= 1 AND "level" <= 8),

  -- Level 5 is Vehicle-Only (FMCSA definition, not a label): the ONLY level
  -- that may carry no driver. Mirrors DRIVERLESS_LEVELS in vocabulary.ts.
  -- Every composite FK above is vacuously satisfied for a NULL driverId
  -- (MATCH SIMPLE), so THIS constraint is what makes "a driver inspection
  -- with no driver" impossible at the database.
  CONSTRAINT "RoadsideInspection_driver_required_check"
    CHECK ("driverId" IS NOT NULL OR "level" = 5),

  -- The closed status vocabulary. Mirrors ROADSIDE_STATUSES in vocabulary.ts.
  CONSTRAINT "RoadsideInspection_status_check"
    CHECK ("status" IN ('Open', 'CorrectionCertified', 'Closed')),

  -- The certification stamp can only describe the state the row is in
  -- (C-30): CorrectionCertified REQUIRES a date and an actor; Open FORBIDS
  -- every stamp column (a reopen must clear them); Closed may carry them
  -- (closed after certification) or not (closed clean).
  CONSTRAINT "RoadsideInspection_certification_stamp_check"
    CHECK (
      ("status" <> 'CorrectionCertified' OR ("correctedAt" IS NOT NULL AND "certifiedByEmail" IS NOT NULL)) AND
      ("status" <> 'Open' OR ("correctedAt" IS NULL AND "certifiedByEmail" IS NULL AND "certificationNote" IS NULL))
    ),

  -- "HH:MM" 24-hour local clock or NULL. Mirrors INSPECTION_TIME_PATTERN in
  -- vocabulary.ts (the lockstep test compares the pattern TEXT).
  CONSTRAINT "RoadsideInspection_inspectionTime_check"
    CHECK ("inspectionTime" IS NULL OR "inspectionTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),

  -- The derived rollup is a non-negative integer sum of magnitudes.
  CONSTRAINT "RoadsideInspection_rollup_check"
    CHECK ("totalFineCents" >= 0),

  CONSTRAINT "RoadsideInspection_text_check"
    CHECK (
      length("reportNumber") BETWEEN 1 AND 40 AND
      ("state"             IS NULL OR length("state")             BETWEEN 1 AND 40)  AND
      ("city"              IS NULL OR length("city")              BETWEEN 1 AND 120) AND
      ("locationNote"      IS NULL OR length("locationNote")      BETWEEN 1 AND 500) AND
      ("certifiedByEmail"  IS NULL OR length("certifiedByEmail")  BETWEEN 1 AND 200) AND
      ("certificationNote" IS NULL OR length("certificationNote") BETWEEN 1 AND 2000) AND
      ("reportFileKey"     IS NULL OR length("reportFileKey")     BETWEEN 1 AND 500) AND
      ("reportFilename"    IS NULL OR length("reportFilename")    BETWEEN 1 AND 300)
    )
);

-- Composite tenant key: RoadsideViolation references ("orgId","id") rather
-- than "id" alone (schema:1690-1694 rationale).
CREATE UNIQUE INDEX "RoadsideInspection_orgId_id_key"
  ON public."RoadsideInspection"("orgId", "id");

-- C-1. PARTIAL, not full: a full unique on a soft-delete table lets an
-- ARCHIVED (mis-entered) report burn its number forever — the Settlement
-- voided-reissue / Truck unit-number bug (20260811160000/migration.sql:79-91).
-- roadside-partial-unique.db.test.ts proves archive -> re-create with the
-- same reportNumber SUCCEEDS and two ACTIVE rows with one number 23505.
CREATE UNIQUE INDEX "RoadsideInspection_orgId_reportNumber_active_key"
  ON public."RoadsideInspection"("orgId", "reportNumber")
  WHERE "archivedAt" IS NULL;

-- Prisma-visible plain indexes (Prisma's generated names, §2.1).
CREATE INDEX "RoadsideInspection_orgId_reportNumber_idx"
  ON public."RoadsideInspection"("orgId", "reportNumber");
CREATE INDEX "RoadsideInspection_orgId_inspectionDate_idx"
  ON public."RoadsideInspection"("orgId", "inspectionDate");
CREATE INDEX "RoadsideInspection_orgId_status_idx"
  ON public."RoadsideInspection"("orgId", "status");
CREATE INDEX "RoadsideInspection_orgId_driverId_idx"
  ON public."RoadsideInspection"("orgId", "driverId");
CREATE INDEX "RoadsideInspection_orgId_coDriverId_idx"
  ON public."RoadsideInspection"("orgId", "coDriverId");
CREATE INDEX "RoadsideInspection_orgId_truckId_idx"
  ON public."RoadsideInspection"("orgId", "truckId");
CREATE INDEX "RoadsideInspection_orgId_trailerId_idx"
  ON public."RoadsideInspection"("orgId", "trailerId");
CREATE INDEX "RoadsideInspection_orgId_tripId_idx"
  ON public."RoadsideInspection"("orgId", "tripId");
CREATE INDEX "RoadsideInspection_orgId_loadId_idx"
  ON public."RoadsideInspection"("orgId", "loadId");

CREATE TABLE public."RoadsideViolation" (
  "id"             TEXT NOT NULL,
  "orgId"          TEXT NOT NULL,
  "inspectionId"   TEXT NOT NULL,
  "section"        TEXT NOT NULL,
  "code"           TEXT,
  "description"    TEXT NOT NULL,
  "outOfService"   BOOLEAN NOT NULL DEFAULT false,
  "unitType"       TEXT NOT NULL,
  -- MONEY: integer cents, a MAGNITUDE. Never Float, never NULL-means-zero.
  "fineCents"      INTEGER NOT NULL DEFAULT 0,
  "correctedAt"    TIMESTAMP(3),
  "correctionNote" TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,

  CONSTRAINT "RoadsideViolation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RoadsideViolation_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Cascade is correct HERE (a violation has no existence apart from its
  -- report); Restrict is correct on the report's subject FKs above.
  CONSTRAINT "RoadsideViolation_orgId_inspectionId_fkey"
    FOREIGN KEY ("orgId", "inspectionId") REFERENCES public."RoadsideInspection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,

  -- The closed unit vocabulary. Mirrors ROADSIDE_UNIT_TYPES in vocabulary.ts.
  CONSTRAINT "RoadsideViolation_unitType_check"
    CHECK ("unitType" IN ('Driver', 'Truck', 'Trailer')),

  -- Magnitude bounds: >= 0 (a fine is never negative) and <= $1,000,000
  -- (mirrors MAX_FINE_CENTS in vocabulary.ts). This does NOT by itself keep
  -- the Int32 sum in RoadsideInspection.totalFineCents safe: 22 violations at
  -- the cap is 2.2e9 cents > INT32_MAX (2,147,483,647). The writer refuses a
  -- prospective sum past INT32_MAX with a typed 422 (fine-total-overflow)
  -- BEFORE writing (ARCH-SPEC-tree2 §5.1); derive.ts's own throw is the
  -- corrupt-column backstop, never the client-facing path.
  CONSTRAINT "RoadsideViolation_fineCents_check"
    CHECK ("fineCents" >= 0 AND "fineCents" <= 100000000),

  -- A correction note describes a correction that happened on a date.
  CONSTRAINT "RoadsideViolation_correction_check"
    CHECK ("correctionNote" IS NULL OR "correctedAt" IS NOT NULL),

  CONSTRAINT "RoadsideViolation_text_check"
    CHECK (
      length("section")     BETWEEN 1 AND 40   AND
      ("code"           IS NULL OR length("code")           BETWEEN 1 AND 40)   AND
      length("description") BETWEEN 1 AND 1000 AND
      ("correctionNote" IS NULL OR length("correctionNote") BETWEEN 1 AND 2000)
    )
);

CREATE UNIQUE INDEX "RoadsideViolation_orgId_id_key"
  ON public."RoadsideViolation"("orgId", "id");
CREATE INDEX "RoadsideViolation_orgId_inspectionId_idx"
  ON public."RoadsideViolation"("orgId", "inspectionId");

-- ---------------------------------------------------------------------------
-- ENABLE + FORCE + tenant_isolation, house shape, copied verbatim from
-- 20260828140000_compliance_document_spine/migration.sql:282-292. ONE policy,
-- no FOR clause => FOR ALL, so rls-coverage.test.ts's inventory of
-- orgId-bearing base tables reads it the same way it reads every other tenant
-- table. The archive-only rule is NOT expressed here (a refusing DELETE policy
-- would make a hard delete a silent 0-row no-op — C-2 upside down); it is
-- enforced where it can RETURN something: no DELETE handler exists on any
-- inspection route, and roadside-single-writer.test.ts fails on any
-- roadsideInspection.delete/deleteMany or raw DELETE FROM "RoadsideInspection".
-- ---------------------------------------------------------------------------
ALTER TABLE public."RoadsideInspection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RoadsideInspection" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."RoadsideInspection"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."RoadsideViolation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RoadsideViolation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."RoadsideViolation"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
