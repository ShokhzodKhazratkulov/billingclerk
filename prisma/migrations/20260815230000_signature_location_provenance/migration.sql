-- Signature-location provenance (owner ruling, 2026-08-15).
--
-- A coordinate on a bill of lading reads as "where this vehicle was signed for".
-- The device supplies a LAST-KNOWN fix, so without a timestamp a cached position
-- from another city hours earlier prints identically to one taken at the dock.
-- For a claim that is worse than having no coordinate at all: a point 200 miles
-- from the pickup lets an adjuster impeach the entire record, whereas an absent
-- one merely proves nothing.
--
-- All four columns are NULLABLE and ADDITIVE. Every existing row keeps its
-- meaning exactly: a signature recorded before this migration has a coordinate
-- whose provenance is unknown, which is precisely what NULL says. Nothing is
-- back-filled, because inventing a capture time for a historical fix would
-- manufacture the very confidence this change exists to remove.
ALTER TABLE "LoadInspection" ADD COLUMN "pickupLocationAt" TIMESTAMP(3);
ALTER TABLE "LoadInspection" ADD COLUMN "pickupLocationAccuracyM" DOUBLE PRECISION;
ALTER TABLE "LoadInspection" ADD COLUMN "deliveryLocationAt" TIMESTAMP(3);
ALTER TABLE "LoadInspection" ADD COLUMN "deliveryLocationAccuracyM" DOUBLE PRECISION;
