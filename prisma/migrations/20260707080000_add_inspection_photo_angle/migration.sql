-- S5 guided photo checklist: optional angle tag on inspection photos.
-- Additive nullable column — no backfill, no data risk; pre-S5 rows stay NULL
-- ("free photo"). Values are app-validated PHOTO_ANGLES tokens (no DB CHECK,
-- matching the repo's app-layer-validation style, same as InspectionDamage.view).
ALTER TABLE "InspectionPhoto" ADD COLUMN "angle" TEXT;
