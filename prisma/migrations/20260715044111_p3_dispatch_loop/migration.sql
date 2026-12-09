-- P3 dispatcher ordering and delay metadata. Additive only; no status/check changes.
ALTER TABLE "Load" ADD COLUMN     "boardPosition" INTEGER,
ADD COLUMN     "delayReason" TEXT,
ADD COLUMN     "delayedAt" TIMESTAMP(3);

-- P3 phone check-ins: source is the comment-documented "gps" | "phone" union.
-- Existing rows backfill to gps through the default; phone rows carry null coordinates.
ALTER TABLE "LoadCheckin" ADD COLUMN     "note" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'gps',
ALTER COLUMN "lat" DROP NOT NULL,
ALTER COLUMN "lng" DROP NOT NULL;
