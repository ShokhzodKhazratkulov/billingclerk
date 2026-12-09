-- Automatic lane mileage (RPM enablement).
--
-- Load.distanceMiles already existed but was populated ONLY by OCR-stated
-- numbers or manual typing, leaving ~1.2% coverage and an em-dash RPM on
-- almost every load. This adds the provenance needed to fill it safely plus a
-- shared lane-distance cache.

-- Provenance for distanceMiles: "stated" | "manual" | "calculated".
-- Nullable: legacy rows predate the column and stay unlabelled.
ALTER TABLE "Load" ADD COLUMN "milesSource" TEXT;
ALTER TABLE "Load" ADD COLUMN "milesCalculatedAt" TIMESTAMP(3);

-- Existing miles were only ever OCR-stated or hand-typed, never computed, so
-- backfill them as "stated". This matters: without it the calculator would see
-- NULL provenance and could not distinguish a contract number from an estimate.
UPDATE "Load" SET "milesSource" = 'stated' WHERE "distanceMiles" IS NOT NULL;

-- Cached driving distance per city pair. Intentionally NOT org-scoped: a
-- Chicago->Detroit lane is the same for every tenant and the row holds no tenant
-- data, so it carries no orgId and is out of scope for the RLS coverage guard
-- (which keys off the presence of an orgId column). Deliberately NO RLS trio
-- here: with no orgId there is nothing to isolate on, and a FORCE RLS table with
-- no policy would deny every read. No explicit GRANT either — production's owner
-- default privileges already grant rls_app DML, while shadow DBs do not define
-- that role (same rationale as the P6 tenant tables).
CREATE TABLE "LaneDistance" (
    "id" TEXT NOT NULL,
    "originKey" TEXT NOT NULL,
    "destinationKey" TEXT NOT NULL,
    "miles" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "originLat" DOUBLE PRECISION NOT NULL,
    "originLng" DOUBLE PRECISION NOT NULL,
    "destLat" DOUBLE PRECISION NOT NULL,
    "destLng" DOUBLE PRECISION NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LaneDistance_pkey" PRIMARY KEY ("id")
);

-- The lookup key: normalized origin/destination pair (lib/mileage
-- normalizePlaceKey), so "Chicago, IL" and "chicago,il" share one row.
CREATE UNIQUE INDEX "LaneDistance_originKey_destinationKey_key"
    ON "LaneDistance"("originKey", "destinationKey");
