-- D-2026-0823-28: an inspection credential must retain the execution owner it
-- was issued for, and every signed phase must retain the exact authority that
-- was revalidated at signature time. Existing null tokens intentionally fail
-- closed and can be safely rotated; existing signed evidence remains usable by
-- the legacy Direct workflow but is never accepted as Trip movement evidence.
BEGIN;

ALTER TABLE public."InspectionToken"
  ADD COLUMN "executionScope" JSONB;

ALTER TABLE public."LoadInspection"
  ADD COLUMN "pickupExecutionScope" JSONB,
  ADD COLUMN "deliveryExecutionScope" JSONB;

-- D-2026-0823-30: COD evidence follows the exact execution owner just like
-- inspection evidence. All-null is explicit Direct scope; Trip reports carry
-- all three identifiers and the write path reauthorizes them under locks.
ALTER TABLE public."CodCollection"
  ADD COLUMN "tripId" TEXT,
  ADD COLUMN "stopId" TEXT,
  ADD COLUMN "movementId" TEXT;

ALTER TABLE public."CodCollection"
  ADD CONSTRAINT "CodCollection_trip_scope_complete_check"
  CHECK (
    ("tripId" IS NULL AND "stopId" IS NULL AND "movementId" IS NULL) OR
    ("tripId" IS NOT NULL AND "stopId" IS NOT NULL AND "movementId" IS NOT NULL)
  );

CREATE INDEX "CodCollection_orgId_tripId_movementId_idx"
  ON public."CodCollection"("orgId", "tripId", "movementId");

ALTER TABLE public."InspectionToken"
  ADD CONSTRAINT "InspectionToken_executionScope_object_check"
  CHECK ("executionScope" IS NULL OR jsonb_typeof("executionScope") = 'object');

ALTER TABLE public."LoadInspection"
  ADD CONSTRAINT "LoadInspection_pickupExecutionScope_object_check"
  CHECK (
    "pickupExecutionScope" IS NULL OR
    jsonb_typeof("pickupExecutionScope") = 'object'
  ),
  ADD CONSTRAINT "LoadInspection_deliveryExecutionScope_object_check"
  CHECK (
    "deliveryExecutionScope" IS NULL OR
    jsonb_typeof("deliveryExecutionScope") = 'object'
  );

COMMIT;
