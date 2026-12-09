-- Driver condition capture (§7): link a condition mark to the context photo it
-- was placed on, and a close-up photo back to the mark it documents.
--
-- Both columns are nullable and additive. Every existing row keeps its meaning:
-- a list-only damage entry has no anchor, a required-angle photo has no mark.
ALTER TABLE "InspectionDamage" ADD COLUMN "anchorPhotoId" TEXT;
ALTER TABLE "InspectionPhoto" ADD COLUMN "damageId" TEXT;

-- Same-tenant FK targets. A single-column FK could be satisfied by ANOTHER
-- tenant's row despite RLS, so both links reference (orgId, id) — the
-- PtiInspection precedent. These uniques are what make that referenceable.
CREATE UNIQUE INDEX "InspectionPhoto_orgId_id_key" ON "InspectionPhoto"("orgId", "id");
CREATE UNIQUE INDEX "InspectionDamage_orgId_id_key" ON "InspectionDamage"("orgId", "id");

CREATE INDEX "InspectionDamage_orgId_anchorPhotoId_idx" ON "InspectionDamage"("orgId", "anchorPhotoId");
CREATE INDEX "InspectionPhoto_orgId_damageId_idx" ON "InspectionPhoto"("orgId", "damageId");

-- ON DELETE NO ACTION, and deliberately NOT SET NULL.
--
-- orgId is NOT NULL on both tables and Postgres SET NULL nulls EVERY column of
-- the foreign key, not only the nullable one. Measured on PG16 against this
-- exact DDL:
--
--   ERROR: null value in column "orgId" of relation "InspectionDamage"
--          violates not-null constraint
--   CONTEXT: UPDATE ONLY "InspectionDamage" SET "orgId" = NULL, ...
--
-- Prisma emits only a WARNING for that shape, so tsc, vitest and prisma
-- generate all stay green while every pre-signature photo delete 500s and the
-- driver's inspection becomes unsignable. Prisma cannot emit the PG15
-- SET NULL (column_list) form, so the intent is inexpressible here at all.
--
-- The delete routes clear the referencing column explicitly inside the same
-- transaction as the delete. That keeps the clean 200/404/409 contract those
-- routes already have.
ALTER TABLE "InspectionDamage"
  ADD CONSTRAINT "InspectionDamage_orgId_anchorPhotoId_fkey"
  FOREIGN KEY ("orgId", "anchorPhotoId") REFERENCES "InspectionPhoto"("orgId", "id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "InspectionPhoto"
  ADD CONSTRAINT "InspectionPhoto_orgId_damageId_fkey"
  FOREIGN KEY ("orgId", "damageId") REFERENCES "InspectionDamage"("orgId", "id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- No GRANT statement: ALTER DEFAULT PRIVILEGES already covers rls_app, and an
-- explicit grant breaks `prisma migrate dev`'s shadow database, which has no
-- such role (20260707041323_add_driver_tma records the same finding).
