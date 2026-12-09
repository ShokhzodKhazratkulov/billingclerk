-- F-2 follow-up: DROP the legacy DriverDocument table and Driver.licenseExpiration
-- column that 20260828140000 kept read-only "for one release" so an application
-- rollback would not meet a missing table. Tree 2 (20260828180000, PR #433) was
-- that release.
--
-- RELEASE 2 OF 2 (expand/contract, DEFECT_LOG C-65 / D-2026-0829-4). Release 1
-- (the PR immediately before this one) marked model DriverDocument and field
-- Driver.licenseExpiration @@ignore/@ignore in prisma/schema.prisma with NO
-- migration -- the generated Prisma client stopped selecting the column/table
-- in release 1 while the DB still carried them. THIS migration is release 2,
-- the NEXT production deploy after release 1 is promoted, never the same one:
-- dropping in the same release as the client change 500s every Driver read for
-- the whole Vercel build+promotion window, because the OLD (still-serving)
-- client enumerates every scalar column by name in its default SELECT and the
-- column would already be gone underneath it (C-65, measured by two
-- independent panel lenses against main's generated client run read-only on a
-- migrated prod fork: P2022 42703 "column t0.licenseExpiration does not
-- exist" on driver.findFirst()/findMany(), load.findFirst({include:{driver:
-- true}}), and 8 bare-select/update call sites on main including
-- src/app/api/drivers/route.ts:41,:78,:201, src/app/api/loads/route.ts:282,
-- src/lib/loads/assign-driver.ts:160, src/lib/loads/create.ts:281,
-- src/lib/qbo/bill-sync.ts:209, src/lib/qbo/class-sync.ts:133). Never
-- UN-ignore (make the client start selecting it again) either surface while
-- the column/table still exists -- that is the same defect in reverse (the
-- Phase S incident this repo already carries in scripts/migrate-deploy.mjs's
-- header: a merged schema change that never reached Neon 500'd every driver
-- query on the EXPAND side; C-65 is the CONTRACT-side mirror). Removing the
-- @@ignore/@ignore markers TOGETHER WITH this DROP, in THIS SAME migration's
-- PR, is the correct shape (see "AFTER THIS MIGRATION DEPLOYS" below) --
-- release 1's client is already what is promoted by the time this build
-- runs, so dropping the column/table underneath it and deleting the
-- model/field from the schema in the same PR changes nothing a
-- currently-serving build depends on.
--
-- Production census: measured read-only by the coordinator ~07:40 ET
-- 2026-08-29 (quoted in this migration's own originating PR's body, not
-- PR #430/#433's -- those two carry the 2026-08-28 census for the SEPARATE
-- facts they measured). DriverDocument = 0 rows, Driver."licenseExpiration"
-- IS NOT NULL = 0 of 21, ComplianceDoc = 0, ComplianceDocVersion = 0,
-- ComplianceAlertSent = 0, ComplianceDoc rows in NRCME/DrugTestPreEmployment
-- = 0. Re-measure immediately before this migration deploys -- release 1 may
-- have shipped days or weeks earlier and the guards below are exactly the
-- mechanism that makes a stale census safe rather than silently wrong.
--
-- THE SELF-GUARD (F-2's own follow-up requirement, QUICKMANAGE_IMPLEMENTATION_
-- PLAN.md's FND-1 section): "must be self-guarding (RAISE if either still holds
-- rows, so a rollback-window write cannot be silently dropped)". Both legacy
-- writers were already retired in 20260828140000's PR (routes deleted,
-- licenseExpiration refused on the wire via z.never()), and release 1 additionally
-- stopped the generated client from selecting either surface -- but the deploy
-- window before release 1 shipped, and any direct-SQL write in between, are
-- exactly the kind of gap the FND-3 invariant exists to close -- this migration
-- FAILS THE BUILD rather than dropping data silently if either legacy surface
-- somehow gained a row.
--
-- ROLLBACK: there is none for the data. A row that trips the P0001 guard below
-- must be migrated BY HAND to ComplianceDoc/ComplianceDocVersion (the retired
-- writers give no automatic mapping -- a DriverDocument.type of "Insurance",
-- for example, maps to ComplianceDoc category "Insurance", docClass "Document")
-- and the guard re-run. No application rollback to ANY deploy before release 1
-- (the @@ignore/@ignore deploy) survives this migration -- the last safe
-- rollback target is release 1 itself, because release 1's client already
-- does not select this column/table and release 0 (the pre-@ignore build)
-- would try to and fail exactly as C-65 describes for the forward direction.
--
-- ON-CALL RECOVERY if this migration's guard trips and wedges `_prisma_migrations`
-- (P3009): 1. migrate the offending row(s) by hand to ComplianceDoc/
-- ComplianceDocVersion under the owner role; 2. `npx prisma migrate resolve
-- --rolled-back 20260829160000_drop_driver_document_and_license_expiration`
-- with `DATABASE_URL=$MIGRATE_DATABASE_URL`; 3. redeploy -- without step 2
-- every later build fails with P3009.
--
-- NOTE (measured 2026-08-29 under prisma migrate deploy 7.8): the P0001 text above
-- does NOT reach the build log -- the RAISE leaves this BEGIN block's connection in
-- an aborted transaction and the only logged line is `current transaction is
-- aborted, commands ignored until end of transaction block`; `_prisma_migrations.
-- logs` is empty. To learn WHICH guard tripped, run the two EXISTS checks by hand as
-- the owner role (`SELECT 1 FROM public."DriverDocument"`; `SELECT 1 FROM public.
-- "Driver" WHERE "licenseExpiration" IS NOT NULL`) or `psql -f` this file as the
-- owner role, which prints the exact message.
--
-- LOCKSTEP: licenseExpiration-retired.test.ts's AST writer guard stays exactly
-- as shipped -- flag (d)/(e) (raw-SQL `$executeRaw`/`$executeRawUnsafe`) is
-- invisible to tsc even with the column physically gone from the schema, so the
-- guard keeps earning its keep after this migration, not before it.
--
-- AFTER THIS MIGRATION DEPLOYS: remove the @@ignore (model DriverDocument) and
-- @ignore (Driver.licenseExpiration, Organization.driverDocuments,
-- Driver.documents) markers and the retired model/field from
-- prisma/schema.prisma in the SAME PR that ships this migration file (they
-- describe a table/column that no longer exists) -- but do NOT ship that
-- schema edit any earlier than this migration, per C-65.
BEGIN;

-- BYPASSRLS preflight (house pattern, copied verbatim in spirit from
-- 20260828180000/migration.sql:76-89 and 20260812180000/migration.sql:11-24).
-- "DriverDocument" and "Driver" are FORCE RLS; under a non-bypass role the
-- EXISTS checks below would see 0 rows regardless of the true row count and
-- the self-guard would LIE (C-1, docs/DEFECT_LOG.md, heading "C-1 · DB-constraint
-- / query semantics diverge from app-layer assumption", "bare queries under
-- RLS see 0 rows"). Fail loudly before touching schema if MIGRATE_DATABASE_URL
-- is ever miswired to a NOBYPASSRLS role.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'DriverDocument / licenseExpiration drop migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

-- THE SELF-GUARD. This is the requirement itself, not a belt-and-suspenders
-- extra: it turns "a rollback-window write landed and this migration silently
-- destroys it" into a FAILED production build a human must resolve by hand.
DO $guard_driver_document$
BEGIN
  IF EXISTS (SELECT 1 FROM public."DriverDocument") THEN
    RAISE EXCEPTION
      'DriverDocument still holds rows: a rollback-window write landed -- migrate them to ComplianceDoc/ComplianceDocVersion before dropping'
      USING ERRCODE = 'P0001';
  END IF;
END
$guard_driver_document$;

DO $guard_license_expiration$
BEGIN
  IF EXISTS (SELECT 1 FROM public."Driver" WHERE "licenseExpiration" IS NOT NULL) THEN
    RAISE EXCEPTION
      'Driver.licenseExpiration still holds a value: a rollback-window write landed -- migrate it to the driver''s ComplianceDoc(''Driver'',''CDL'') current version before dropping the column'
      USING ERRCODE = 'P0001';
  END IF;
END
$guard_license_expiration$;

-- DROP TABLE takes its indexes (DriverDocument_orgId_driverId_idx,
-- DriverDocument_orgId_expirationDate_idx), FKs (DriverDocument_driverId_fkey,
-- DriverDocument_orgId_fkey) and RLS policy (tenant_isolation) with it --
-- confirmed by reading the DDL that created them:
-- prisma/migrations/20260702215649_driver_profile_documents/migration.sql.
DROP TABLE public."DriverDocument";

ALTER TABLE public."Driver" DROP COLUMN "licenseExpiration";

COMMIT;
