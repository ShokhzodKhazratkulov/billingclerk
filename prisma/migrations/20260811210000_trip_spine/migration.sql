-- Trip Operations, PR 2.1: the trip spine.
--
-- Five new tenant-owned tables -- Trip, TripLoad, TripStop, VehicleMovement,
-- TripCommand -- plus the AppConfig-backed trip-number counter convention. This
-- migration is purely ADDITIVE: no existing table is altered, so a failed
-- `next build` after a successful `prisma migrate deploy` (Vercel runs
-- migrations BEFORE the build) leaves production in a consistent state with
-- five unreferenced tables.
--
-- Mirrors 20260811160000_fleet_assets_foundation (hand-written multi-table
-- migration wrapped in BEGIN/COMMIT, RLS trio per table, hand-written partial
-- unique indexes) which in turn mirrors 20260806010000_pti_dvir_foundation.
--
-- ---------------------------------------------------------------------------
-- WHY EVERY CHILD FK IS COMPOSITE
-- ---------------------------------------------------------------------------
-- PostgreSQL referential-integrity checks ALWAYS run with row security
-- disabled. A single-column FK from VehicleMovement to TripStop is therefore
-- satisfiable ACROSS TENANTS: the insert succeeds, RLS then hides the parent on
-- read, and the capacity timeline plus the AllDelivered derivation are silently
-- corrupted with no error anywhere. Carrying "orgId" as the leading column of
-- every FK makes same-tenant membership STRUCTURAL rather than validated.
--
-- The (orgId, id) parents this migration depends on already exist:
--   Driver_orgId_id_key, Vehicle_orgId_id_key   -- added in 20260811160000
--   Truck_orgId_id_key,  Trailer_orgId_id_key   -- added in 20260811160000
--   Load_orgId_id_key                           -- pre-existing
--
-- Trip.settledOnSettlementId is the ONE deliberate single-column FK. It mirrors
-- Load.settledOnSettlementId exactly (ON DELETE SET NULL); Settlement exposes no
-- (orgId, id) key, and diverging buys no safety because the settlement id is
-- server-derived inside the finalize transaction, never client-supplied.
--
-- ---------------------------------------------------------------------------
-- TRIP NUMBER COUNTER -- READ BEFORE TOUCHING
-- ---------------------------------------------------------------------------
-- No counter primitive exists to reuse: there is no CREATE SEQUENCE, no SERIAL
-- and no @default(autoincrement()) anywhere in this schema or migration tree,
-- and Settlement.statementNumber's FOR-UPDATE-plus-count needs a natural parent
-- row that an org-wide number does not have. Trip numbers are therefore
-- allocated by the AppConfig ON-CONFLICT counter copied verbatim from
-- src/lib/invoice.ts:181,199-207, under key `trip_seq:{orgId}`.
--
--   GAPS ARE TOLERATED. A cancelled trip BURNS its number. That is why
--   @@unique([orgId, tripNumber]) below is a FULL unique and not a partial one:
--   the counter is monotonic, so a burned number is never reissued.
--
--   AppConfig HAS NO orgId COLUMN AND NO RLS POLICY. It is the named C-6 #125
--   cross-tenant write vector. The org scope of a trip number lives ENTIRELY in
--   the key string `trip_seq:{orgId}` and has NO database backstop. Any code
--   that builds that key from anything other than the withOrg-resolved orgId is
--   a cross-tenant bug that no constraint here will catch.
--
--   The counter statement must be THE LAST STATEMENT BEFORE THE TRIP INSERT. It
--   holds the counter row's lock for the remainder of the transaction; placed
--   first it serializes every trip creation in the org behind route geocoding
--   and driver-availability calls, pushing concurrent creates toward withOrg's
--   15s timeout (src/lib/with-org.ts:71-73).
--
-- ---------------------------------------------------------------------------
-- TRIPSTOP SEQUENCE: THE TWO-PHASE REORDER IS THE ONLY SANCTIONED SHAPE
-- ---------------------------------------------------------------------------
-- TripStop_orgId_tripId_sequence_key is an IMMEDIATE, NON-DEFERRABLE unique
-- index (that is all Prisma's @@unique can emit). It is checked row-by-row
-- mid-statement, so the natural shift
--   UPDATE "TripStop" SET sequence = sequence + 1 WHERE sequence >= 2
-- raises 23505 on the FIRST non-append reorder. The repo's only other
-- positional writer sidesteps this by never shifting
-- (src/lib/p6/vehicle-writer.ts:208-218).
--
-- Every reorder MUST therefore run, inside the trip advisory lock, as:
--   -- 1. move every stop on the trip out of the target range
--   UPDATE "TripStop" SET "sequence" = "sequence" + 1000000
--     WHERE "orgId" = $1 AND "tripId" = $2;
--   -- 2. write the final 1..N in the requested order
--   UPDATE "TripStop" SET "sequence" = $n WHERE "orgId" = $1 AND "id" = $stopId;
--
-- DEFERRABLE was considered and REJECTED: it would require
-- `SET CONSTRAINTS ... DEFERRED` as the first statement of every transaction
-- touching the table -- an invisible, un-lintable requirement the next
-- contributor will omit -- and the only DEFERRABLE usage in this migration tree
-- is CONSTRAINT TRIGGERs
-- (20260716230000_p6_canonical_writer_split/migration.sql:315-345), never a
-- unique constraint.
--
-- Sequence contiguity is deliberately NOT constrained: a Cancelled or Skipped
-- stop retains its slot as history.
--
-- ---------------------------------------------------------------------------
-- No GRANT statement: ALTER DEFAULT PRIVILEGES already covers rls_app on new
-- owner-created tables, and an explicit GRANT breaks `prisma migrate dev`'s
-- shadow database, which has no rls_app role. Same rationale as
-- 20260804120000_needs_attention_phase1.
--
-- None of the five tables is BOOTSTRAP_EXEMPT: nothing here is read before an
-- organization is known.
--
-- DEPLOY ORDER: sorts after 20260811180000_settlement_earning_kinds. Re-check
-- this folder's timestamp against origin/main immediately before merge --
-- 20260806010000 was issued twice on concurrent branches and had to be renamed.
BEGIN;

-- ---------------------------------------------------------------------------
-- Trip -- one driver's ordered, same-day, multi-load run.
--
-- The census that justified this table: 487 of 539 driver-days carry 2+ loads
-- (90%), genuinely multi-stop, routinely cross-broker; 1,451 of 1,522 loads
-- deliver the SAME DAY they are picked up (95%). plannedEndAt exists for the 5%
-- tail, not as the normal case.
-- ---------------------------------------------------------------------------
CREATE TABLE public."Trip" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  -- Allocated by the AppConfig ON-CONFLICT counter, key `trip_seq:{orgId}`.
  -- See the counter rule in the header. A cancelled trip's number is burned.
  "tripNumber" TEXT NOT NULL,
  "name" TEXT,
  "status" TEXT NOT NULL DEFAULT 'Planning',

  "driverId" TEXT,
  "truckId" TEXT,
  "trailerId" TEXT,
  "dispatcherUserId" TEXT,

  "plannedStartAt" TIMESTAMP(3),
  "actualStartAt" TIMESTAMP(3),
  "plannedEndAt" TIMESTAMP(3),
  "actualEndAt" TIMESTAMP(3),

  "startAnchorType" TEXT,
  "startAnchorName" TEXT,
  "startAnchorAddress" TEXT,
  "startAnchorLat" DOUBLE PRECISION,
  "startAnchorLng" DOUBLE PRECISION,

  "endAnchorType" TEXT,
  "endAnchorName" TEXT,
  "endAnchorAddress" TEXT,
  "endAnchorLat" DOUBLE PRECISION,
  "endAnchorLng" DOUBLE PRECISION,

  -- Whole MILES, not money. Named without a Cents suffix precisely so a future
  -- reader cannot mistake them for currency (C-5).
  "plannedMiles" INTEGER,
  "actualMiles" INTEGER,

  "releasedAt" TIMESTAMP(3),
  "driverAcknowledgedAt" TIMESTAMP(3),
  "allDeliveredAt" TIMESTAMP(3),
  -- The OFFICE close. THIS is the settlement period predicate, not
  -- allDeliveredAt.
  "completedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "cancellationReason" TEXT,

  "settledOnSettlementId" TEXT,
  -- Optimistic-concurrency token for the one-statement CAS in the command path.
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Trip_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Trip_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Trip_driver_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Trip_truck_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Trip_trailer_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Single-column BY DESIGN -- mirrors Load.settledOnSettlementId. See header.
  CONSTRAINT "Trip_settledOnSettlementId_fkey"
    FOREIGN KEY ("settledOnSettlementId") REFERENCES public."Settlement"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,

  CONSTRAINT "Trip_status_check"
    CHECK ("status" IN ('Planning', 'Ready', 'Released', 'InProgress',
                        'AllDelivered', 'Completed', 'Cancelled')),
  -- Miles are a distance, never negative. A negative planned mileage would
  -- silently invert a PerMile compensation basis.
  CONSTRAINT "Trip_miles_check"
    CHECK (("plannedMiles" IS NULL OR "plannedMiles" >= 0)
       AND ("actualMiles"  IS NULL OR "actualMiles"  >= 0)),
  -- status and cancelledAt must agree in BOTH directions: a Cancelled trip
  -- carries a timestamp, and a non-Cancelled trip does not claim one. Keeps the
  -- two columns from drifting apart. Note this does NOT require
  -- "cancellationReason" -- section 7 does not mandate a reason on cancel, only
  -- on an override, so the column stays optional.
  CONSTRAINT "Trip_cancellation_shape_check"
    CHECK (("status" <> 'Cancelled' AND "cancelledAt" IS NULL)
        OR ("status"  = 'Cancelled' AND "cancelledAt" IS NOT NULL))
);

-- FULL unique, not partial: the counter is monotonic and gaps are tolerated, so
-- a burned number is never reissued and a cancelled trip may keep its number.
CREATE UNIQUE INDEX "Trip_orgId_tripNumber_key" ON public."Trip"("orgId", "tripNumber");
-- The composite identity every same-tenant child FK targets.
CREATE UNIQUE INDEX "Trip_orgId_id_key" ON public."Trip"("orgId", "id");

CREATE INDEX "Trip_orgId_status_plannedStartAt_idx"
  ON public."Trip"("orgId", "status", "plannedStartAt");
CREATE INDEX "Trip_orgId_driverId_status_idx"
  ON public."Trip"("orgId", "driverId", "status");
CREATE INDEX "Trip_orgId_truckId_status_idx"
  ON public."Trip"("orgId", "truckId", "status");
CREATE INDEX "Trip_orgId_trailerId_status_idx"
  ON public."Trip"("orgId", "trailerId", "status");
CREATE INDEX "Trip_orgId_settledOnSettlementId_idx"
  ON public."Trip"("orgId", "settledOnSettlementId");
-- Settlement assembly's trip-pool predicate. Without it every draft scans Trip.
CREATE INDEX "Trip_orgId_driverId_status_completedAt_idx"
  ON public."Trip"("orgId", "driverId", "status", "completedAt");

-- ---------------------------------------------------------------------------
-- TripLoad -- trip membership, with decision history retained.
--
-- There is deliberately NO @@unique([orgId, tripId, loadId]). The active partial
-- index below subsumes it, and a full key would force an upsert that DESTROYS
-- removedByUserId / removedAt / removalReason on a legitimate re-add -- which
-- would make the required test "soft-removed assignments do not block valid
-- reassignment" unpassable.
-- ---------------------------------------------------------------------------
CREATE TABLE public."TripLoad" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "addedByUserId" TEXT NOT NULL,
  "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedByUserId" TEXT,
  "removedAt" TIMESTAMP(3),
  "removalReason" TEXT,

  CONSTRAINT "TripLoad_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripLoad_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripLoad_trip_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripLoad_load_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- A removal must record WHO alongside WHEN, or the history is unusable for
  -- the dispute it exists to settle. "removalReason" is deliberately NOT
  -- required: office workflows capture it, but forcing it here would block a
  -- system-initiated removal -- notably the cancel path, which stamps
  -- removedAt on every membership in one transaction.
  --
  -- FORWARD-LOOKING CAVEAT: this requires a USER actor, while
  -- TripCommand_actor_check deliberately admits driver-only actors. No v1 path
  -- removes a load from the driver channel (removal and cancel are office-only
  -- per section 7). If one is ever added, widen this check rather than minting
  -- a synthetic user id.
  CONSTRAINT "TripLoad_removal_shape_check"
    CHECK (("removedAt" IS NULL     AND "removedByUserId" IS NULL)
        OR ("removedAt" IS NOT NULL AND "removedByUserId" IS NOT NULL))
);

CREATE UNIQUE INDEX "TripLoad_orgId_id_key" ON public."TripLoad"("orgId", "id");
-- So VehicleMovement can reference TripLoad tenant-safely AND structurally agree
-- with its own loadId -- the shape that makes the two load paths unable to
-- disagree.
CREATE UNIQUE INDEX "TripLoad_orgId_id_loadId_key"
  ON public."TripLoad"("orgId", "id", "loadId");

-- C-1: one ACTIVE membership per load. Soft-removed rows are history and must
-- not occupy the key. A load can belong to exactly one live trip at a time.
CREATE UNIQUE INDEX "TripLoad_active_load_key"
  ON public."TripLoad" ("orgId", "loadId")
  WHERE "removedAt" IS NULL;

CREATE INDEX "TripLoad_orgId_tripId_loadId_idx"
  ON public."TripLoad"("orgId", "tripId", "loadId");
CREATE INDEX "TripLoad_orgId_tripId_removedAt_idx"
  ON public."TripLoad"("orgId", "tripId", "removedAt");
CREATE INDEX "TripLoad_orgId_loadId_removedAt_idx"
  ON public."TripLoad"("orgId", "loadId", "removedAt");

-- ---------------------------------------------------------------------------
-- TripStop -- the ordered stop list. See the two-phase reorder ruling in the
-- header before writing ANY code that changes a sequence.
-- ---------------------------------------------------------------------------
CREATE TABLE public."TripStop" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "locationType" TEXT,
  "purpose" TEXT,
  "name" TEXT NOT NULL,
  "address" TEXT,
  "city" TEXT,
  "state" TEXT,
  "postalCode" TEXT,
  "contactName" TEXT,
  "contactPhone" TEXT,
  "latitude" DOUBLE PRECISION,
  "longitude" DOUBLE PRECISION,

  "appointmentStart" TIMESTAMP(3),
  "appointmentEnd" TIMESTAMP(3),
  "plannedArrivalAt" TIMESTAMP(3),
  "actualArrivalAt" TIMESTAMP(3),
  "actualDepartureAt" TIMESTAMP(3),

  "status" TEXT NOT NULL DEFAULT 'Planned',
  "driverNotes" TEXT,
  "exceptionReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TripStop_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripStop_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripStop_trip_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripStop_status_check"
    CHECK ("status" IN ('Planned', 'EnRoute', 'Arrived', 'Working',
                        'Departed', 'Skipped', 'Cancelled')),
  -- Positive only. There is deliberately NO upper bound: phase 1 of the
  -- sanctioned reorder parks every stop at sequence + 1000000, so any ceiling at
  -- or below that value would reject the ONLY legal reorder shape this schema
  -- permits. INTEGER's 2.1e9 range absorbs the park offset with room to spare.
  CONSTRAINT "TripStop_sequence_check"
    CHECK ("sequence" >= 1),
  -- An appointment window that ends before it starts is a data-entry error that
  -- would silently invert every downstream ETA comparison.
  CONSTRAINT "TripStop_appointment_window_check"
    CHECK ("appointmentStart" IS NULL OR "appointmentEnd" IS NULL
        OR "appointmentEnd" >= "appointmentStart")
);

CREATE UNIQUE INDEX "TripStop_orgId_tripId_sequence_key"
  ON public."TripStop"("orgId", "tripId", "sequence");
-- Target of VehicleMovement's composite pickup/delivery FKs. THIS is what makes
-- "both stops belong to the same trip" structural rather than validated.
CREATE UNIQUE INDEX "TripStop_orgId_tripId_id_key"
  ON public."TripStop"("orgId", "tripId", "id");
CREATE UNIQUE INDEX "TripStop_orgId_id_key" ON public."TripStop"("orgId", "id");

CREATE INDEX "TripStop_orgId_tripId_status_idx"
  ON public."TripStop"("orgId", "tripId", "status");

-- ---------------------------------------------------------------------------
-- VehicleMovement -- the load-to-stop join. Effectively one row per load at v1
-- (99.1% of loads carry exactly one vehicle, census section 2). The TABLE ships
-- now because nothing else connects a load to its two stops; the per-vehicle
-- SURFACES are deferred.
-- ---------------------------------------------------------------------------
CREATE TABLE public."VehicleMovement" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "tripLoadId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "vehicleId" TEXT NOT NULL,
  "pickupStopId" TEXT NOT NULL,
  "deliveryStopId" TEXT NOT NULL,

  -- DERIVED DISPLAY value only. "removedAt" is THE tombstone -- never branch on
  -- status = 'Removed'.
  "status" TEXT NOT NULL DEFAULT 'Planned',

  -- v1-UNUSED. No UI writes these; 0.9% of loads carry >1 vehicle, so deck
  -- geometry has nothing to arrange. Retained as nullable columns so the
  -- deferred phase needs no migration to start.
  "deckPosition" TEXT,
  "loadingSequence" INTEGER,
  "unloadingSequence" INTEGER,
  "capacityUnits" INTEGER NOT NULL DEFAULT 1,

  "pickedUpAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "exceptionCode" TEXT,
  "exceptionNote" TEXT,
  -- THE tombstone, and the only one. A doubled tombstone (removedAt AND
  -- status='Removed' as independent signals) drifts, and the partial index then
  -- guards the wrong one -- the same C-1 shape this repo has hit twice already.
  "removedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "VehicleMovement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "VehicleMovement_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "VehicleMovement_trip_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Three columns: the movement's stop must belong to the movement's OWN trip.
  CONSTRAINT "VehicleMovement_pickupStop_fkey"
    FOREIGN KEY ("orgId", "tripId", "pickupStopId")
    REFERENCES public."TripStop"("orgId", "tripId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VehicleMovement_deliveryStop_fkey"
    FOREIGN KEY ("orgId", "tripId", "deliveryStopId")
    REFERENCES public."TripStop"("orgId", "tripId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Three columns: the movement's loadId must equal the membership's loadId.
  CONSTRAINT "VehicleMovement_tripLoad_fkey"
    FOREIGN KEY ("orgId", "tripLoadId", "loadId")
    REFERENCES public."TripLoad"("orgId", "id", "loadId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VehicleMovement_vehicle_fkey"
    FOREIGN KEY ("orgId", "vehicleId") REFERENCES public."Vehicle"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  CONSTRAINT "VehicleMovement_status_check"
    CHECK ("status" IN ('Planned', 'ReadyForPickup', 'PickedUp', 'OnDeck',
                        'DeliveryException', 'Delivered', 'Removed')),
  -- A movement occupies at least one slot; zero would make a trip look
  -- infinitely capacious to the Phase-4 capacity engine.
  CONSTRAINT "VehicleMovement_capacityUnits_check"
    CHECK ("capacityUnits" >= 1),
  -- A vehicle cannot be delivered before it was picked up.
  CONSTRAINT "VehicleMovement_chronology_check"
    CHECK ("pickedUpAt" IS NULL OR "deliveredAt" IS NULL
        OR "deliveredAt" >= "pickedUpAt"),
  -- A pickup and its delivery must be different stops, or the run has a
  -- zero-length leg that the mileage engine will happily price at 0.
  CONSTRAINT "VehicleMovement_distinct_stops_check"
    CHECK ("pickupStopId" <> "deliveryStopId")
);

CREATE UNIQUE INDEX "VehicleMovement_orgId_id_key"
  ON public."VehicleMovement"("orgId", "id");

-- Demoted from a full unique: a removed movement must not burn the key. A
-- vehicle reported missing at an auction lot and located at 16:00 has to be
-- re-addable to the same trip WITHOUT destroying the exception evidence.
CREATE UNIQUE INDEX "VehicleMovement_active_vehicle_key"
  ON public."VehicleMovement" ("orgId", "tripId", "vehicleId")
  WHERE "removedAt" IS NULL;

CREATE INDEX "VehicleMovement_orgId_tripId_vehicleId_idx"
  ON public."VehicleMovement"("orgId", "tripId", "vehicleId");
CREATE INDEX "VehicleMovement_orgId_tripId_status_idx"
  ON public."VehicleMovement"("orgId", "tripId", "status");
CREATE INDEX "VehicleMovement_orgId_pickupStopId_idx"
  ON public."VehicleMovement"("orgId", "pickupStopId");
CREATE INDEX "VehicleMovement_orgId_deliveryStopId_idx"
  ON public."VehicleMovement"("orgId", "deliveryStopId");
CREATE INDEX "VehicleMovement_orgId_loadId_idx"
  ON public."VehicleMovement"("orgId", "loadId");

-- ---------------------------------------------------------------------------
-- TripCommand -- the command and idempotency ledger.
--
-- payloadHash covers a CANONICAL SUBSET of the request: the command, the target
-- ids, and the business fields that determine the effect. clientTimestamp,
-- location and deviceId are recorded on the row for AUDIT and are EXCLUDED from
-- the intent comparison -- a naive whole-body hash makes an outbox retry (with a
-- re-stamped timestamp and a refreshed GPS fix) report a hard collision on a
-- command that already succeeded. The repo precedent for comparing specific
-- business fields rather than a blind hash is
-- src/lib/mobile/workflow-server.ts:198-199.
-- ---------------------------------------------------------------------------
CREATE TABLE public."TripCommand" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "command" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "actorUserId" TEXT,
  "actorDriverId" TEXT,
  -- Recorded for audit. EXCLUDED from the intent comparison -- see header.
  "deviceId" TEXT,
  "clientTimestamp" TIMESTAMP(3),
  "locationLat" DOUBLE PRECISION,
  "locationLng" DOUBLE PRECISION,
  "expectedVersion" INTEGER,
  "versionAfter" INTEGER,
  "payloadHash" TEXT NOT NULL,
  "result" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TripCommand_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripCommand_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripCommand_trip_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- A command must have an actor. An unattributed state change on a money-
  -- bearing run is unauditable.
  CONSTRAINT "TripCommand_actor_check"
    CHECK ("actorUserId" IS NOT NULL OR "actorDriverId" IS NOT NULL)
);

-- The replay key. One row per (org, requestId); a retry finds this row and
-- replays its stored result byte-identically.
CREATE UNIQUE INDEX "TripCommand_orgId_requestId_key"
  ON public."TripCommand"("orgId", "requestId");
CREATE INDEX "TripCommand_orgId_tripId_createdAt_idx"
  ON public."TripCommand"("orgId", "tripId", "createdAt");

-- ---------------------------------------------------------------------------
-- ENABLE + FORCE + tenant_isolation, house shape, copied verbatim from
-- 20260811160000_fleet_assets_foundation.
--
-- rls-coverage.test.ts auto-enrolls all five tables (it inventories
-- information_schema for every public BASE TABLE with an "orgId" column) and
-- asserts FORCE + policy presence; rls-ddl-trips.test.ts asserts ENABLE and the
-- exact policy expressions plus every composite FK's conkey/confkey/confdeltype;
-- rls-behavior-trips.test.ts proves the policies actually FILTER under the
-- NOBYPASSRLS rls_app role. No GRANT here -- see the header.
-- ---------------------------------------------------------------------------
ALTER TABLE public."Trip" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Trip" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Trip"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."TripLoad" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripLoad" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripLoad"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."TripStop" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripStop" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripStop"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."VehicleMovement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."VehicleMovement" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."VehicleMovement"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."TripCommand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripCommand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripCommand"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
