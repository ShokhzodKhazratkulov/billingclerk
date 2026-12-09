-- Trip Operations, PR 1: fleet asset foundation + composite tenant keys.
--
-- Two new tenant-owned tables (Truck, Trailer) plus TWO index-only additions to
-- existing tables. Nothing references the new tables yet: Load.truckId/trailerId
-- land in PR 1.3, PtiInspection.truckId/trailerId in PR 1.4, Trip.truckId/
-- trailerId in PR 2.1. This migration is therefore purely additive.
--
-- Mirrors 20260804120000_needs_attention_phase1 (hand-written multi-table
-- migration wrapped in BEGIN/COMMIT) and 20260806010000_pti_dvir_foundation
-- (RLS trio + hand-written partial unique indexes).
--
-- WHY the two extra unique indexes on EXISTING tables:
--   Driver and Vehicle are composite-FK PARENTS for the trip tables that follow
--   (Trip.driverId, DriverCompensationPolicy.driverId, VehicleMovement.vehicleId),
--   but neither exposes ("orgId","id") today -- Driver carries only
--   @@index([orgId]) and Vehicle only (orgId, orderId, id) plus
--   (orgId, orderId, assignedLoadId, id). Without these keys the composite FK
--   cannot be DECLARED at all, and a single-column fallback would be satisfiable
--   ACROSS TENANTS: PostgreSQL referential-integrity checks always run with row
--   security disabled, so RLS is not a backstop here.
--   They are placed in this small migration so PR 2.1 is new tables only.
--   Both are index builds over a SUPERSET of the primary key -- "id" is already
--   unique, therefore ("orgId","id") is trivially unique -- so neither can fail on
--   existing rows. Measured against production 2026-08-11: Driver = 19 rows,
--   Vehicle = 1,549 rows, so the SHARE lock during the build is sub-second.
--
-- No GRANT statement: ALTER DEFAULT PRIVILEGES already covers rls_app on new
-- owner-created tables, and an explicit GRANT breaks `prisma migrate dev`'s
-- shadow database, which has no rls_app role. Same rationale as
-- 20260804120000_needs_attention_phase1.
--
-- Neither new table is BOOTSTRAP_EXEMPT: nothing here is read before an
-- organization is known.
--
-- DEPLOY ORDER: sorts after 20260808222649_customer_payer_alias. Re-check this
-- folder's timestamp against origin/main immediately before merge -- 20260806010000
-- was issued twice on concurrent branches and had to be renamed.
BEGIN;

-- A power unit. Until now the only equipment identity in the system was
-- PtiInspection."equipmentLabel", free text.
CREATE TABLE public."Truck" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "unitNumber" TEXT NOT NULL,
  "vin" TEXT,
  "year" INTEGER,
  "make" TEXT,
  "model" TEXT,
  "licensePlate" TEXT,
  "plateState" TEXT,
  "ownershipType" TEXT,
  -- Whole MILES, not money. Every money column in this schema ends in "Cents".
  "odometer" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'Active',
  -- THE retirement tombstone, and the only one: "status" carries no 'Archived'
  -- member, so the partial unique indexes below key off one unambiguous signal
  -- rather than two that can drift apart.
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Truck_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Truck_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Truck_status_check"
    CHECK ("status" IN ('Active', 'OutOfService')),
  CONSTRAINT "Truck_ownershipType_check"
    CHECK ("ownershipType" IS NULL OR "ownershipType" IN ('Owned', 'Leased', 'OwnerOperator')),
  CONSTRAINT "Truck_odometer_check"
    CHECK ("odometer" IS NULL OR "odometer" >= 0)
);

-- Composite tenant key: Trip.truckId, Load.truckId and PtiInspection.truckId will
-- reference ("orgId","id") rather than "id" alone, so no child can point at
-- another tenant's asset.
CREATE UNIQUE INDEX "Truck_orgId_id_key" ON public."Truck"("orgId", "id");

-- C-1: a full unique on a soft-delete table burns the key forever -- an archived
-- truck would permanently block re-issuing its unit number, the same bug as
-- Settlement voided-reissue and Vehicle void. Partial uniques exclude the
-- tombstone; the Prisma @@unique is demoted to @@index.
CREATE UNIQUE INDEX "Truck_orgId_unitNumber_active_key"
  ON public."Truck"("orgId", "unitNumber")
  WHERE "archivedAt" IS NULL;
-- Nullable key AND soft delete, so BOTH predicates are required (the nullable
-- half follows DriverExpense_orgId_requestId_key).
CREATE UNIQUE INDEX "Truck_orgId_vin_active_key"
  ON public."Truck"("orgId", "vin")
  WHERE "vin" IS NOT NULL AND "archivedAt" IS NULL;

CREATE INDEX "Truck_orgId_unitNumber_idx" ON public."Truck"("orgId", "unitNumber");
CREATE INDEX "Truck_orgId_vin_idx" ON public."Truck"("orgId", "vin");
CREATE INDEX "Truck_orgId_status_idx" ON public."Truck"("orgId", "status");

-- A trailer. "trailerType" is the FORM FACTOR only; the open/enclosed axis is the
-- separate "enclosed" boolean, so the two are orthogonal and cannot contradict
-- each other. The CarHauler/Hotshot split mirrors the equipment split
-- src/lib/pti-templates.ts already makes.
CREATE TABLE public."Trailer" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "unitNumber" TEXT NOT NULL,
  "vin" TEXT,
  "year" INTEGER,
  "make" TEXT,
  "model" TEXT,
  "licensePlate" TEXT,
  "plateState" TEXT,
  "trailerType" TEXT NOT NULL,
  -- Whole VEHICLES, not money.
  "nominalVehicleCapacity" INTEGER NOT NULL,
  -- Whole POUNDS, not money.
  "maxCargoWeightLbs" INTEGER,
  "enclosed" BOOLEAN NOT NULL DEFAULT false,
  "inoperableCapable" BOOLEAN NOT NULL DEFAULT false,
  "deckLayout" JSONB,
  "status" TEXT NOT NULL DEFAULT 'Active',
  -- THE retirement tombstone, and the only one -- see "Truck"."archivedAt".
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Trailer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Trailer_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Trailer_status_check"
    CHECK ("status" IN ('Active', 'OutOfService')),
  CONSTRAINT "Trailer_trailerType_check"
    CHECK ("trailerType" IN ('CarHauler', 'Hotshot', 'Flatbed', 'Other')),
  -- A zero- or negative-capacity trailer would make the Phase-4 capacity engine
  -- silently block every trip on it rather than raise.
  CONSTRAINT "Trailer_capacity_check"
    CHECK ("nominalVehicleCapacity" >= 1),
  CONSTRAINT "Trailer_weight_check"
    CHECK ("maxCargoWeightLbs" IS NULL OR "maxCargoWeightLbs" > 0)
);

CREATE UNIQUE INDEX "Trailer_orgId_id_key" ON public."Trailer"("orgId", "id");

-- C-1, same rationale as Truck above.
CREATE UNIQUE INDEX "Trailer_orgId_unitNumber_active_key"
  ON public."Trailer"("orgId", "unitNumber")
  WHERE "archivedAt" IS NULL;
CREATE UNIQUE INDEX "Trailer_orgId_vin_active_key"
  ON public."Trailer"("orgId", "vin")
  WHERE "vin" IS NOT NULL AND "archivedAt" IS NULL;

CREATE INDEX "Trailer_orgId_unitNumber_idx" ON public."Trailer"("orgId", "unitNumber");
CREATE INDEX "Trailer_orgId_vin_idx" ON public."Trailer"("orgId", "vin");
CREATE INDEX "Trailer_orgId_status_idx" ON public."Trailer"("orgId", "status");

-- ---------------------------------------------------------------------------
-- Composite tenant keys on EXISTING parents. Index-only; cannot fail on live
-- data because "id" is already the primary key. See the header for why these
-- are required before any trip table can declare a tenant-safe FK.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "Driver_orgId_id_key" ON public."Driver"("orgId", "id");
CREATE UNIQUE INDEX "Vehicle_orgId_id_key" ON public."Vehicle"("orgId", "id");

-- ---------------------------------------------------------------------------
-- ENABLE + FORCE + tenant_isolation, house shape, copied verbatim from
-- 20260806010000_pti_dvir_foundation.
-- rls-coverage.test.ts auto-enrolls both tables (it inventories information_schema
-- for every public BASE TABLE with an "orgId" column) and asserts FORCE + policy
-- presence; rls-ddl-fleet.test.ts asserts ENABLE and the exact policy expressions;
-- rls-behavior-fleet.test.ts proves the policies actually FILTER under the
-- NOBYPASSRLS rls_app role. No GRANT here -- see the header.
-- ---------------------------------------------------------------------------
ALTER TABLE public."Truck" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Truck" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Truck"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."Trailer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Trailer" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Trailer"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
