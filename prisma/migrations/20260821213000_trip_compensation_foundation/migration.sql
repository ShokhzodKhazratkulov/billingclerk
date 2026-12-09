-- Trip Operations Phase 11.1: immutable policy revisions and frozen Trip pay.
--
-- All money is integer cents. percentBps is the DRIVER share (0..10000), while
-- Driver.marginPercent remains the company's Float percentage for direct loads.
-- Confirmed compensation is void-and-reissue history; partial uniques therefore
-- ignore only the explicit Voided tombstone. Every tenant FK carries orgId
-- because PostgreSQL referential-integrity checks bypass RLS.
--
-- No GRANT: owner default privileges cover rls_app, and naming that role here
-- would break Prisma shadow databases where the role does not exist.
BEGIN;

CREATE TABLE public."DriverCompensationPolicy" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "executionScope" TEXT NOT NULL,
  "basis" TEXT NOT NULL,
  "percentBps" INTEGER,
  "flatCents" INTEGER,
  "perVehicleCents" INTEGER,
  "perMileCents" INTEGER,
  "perStopCents" INTEGER,
  "effectiveFrom" TIMESTAMP(3) NOT NULL,
  "effectiveTo" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DriverCompensationPolicy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DriverCompensationPolicy_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DriverCompensationPolicy_driver_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DriverCompensationPolicy_scope_check"
    CHECK ("executionScope" IN ('Trip', 'Direct')),
  CONSTRAINT "DriverCompensationPolicy_basis_check"
    CHECK ("basis" IN ('PercentGross', 'FlatPerTrip', 'FlatPerLoad',
                        'PerVehicle', 'PerMile', 'PerStop', 'Hybrid', 'Manual')),
  CONSTRAINT "DriverCompensationPolicy_percent_check"
    CHECK ("percentBps" IS NULL OR "percentBps" BETWEEN 0 AND 10000),
  CONSTRAINT "DriverCompensationPolicy_amounts_check"
    CHECK (("flatCents" IS NULL OR "flatCents" >= 0)
       AND ("perVehicleCents" IS NULL OR "perVehicleCents" >= 0)
       AND ("perMileCents" IS NULL OR "perMileCents" >= 0)
       AND ("perStopCents" IS NULL OR "perStopCents" >= 0)),
  CONSTRAINT "DriverCompensationPolicy_window_check"
    CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"),
  CONSTRAINT "DriverCompensationPolicy_shape_check" CHECK (
       ("basis" = 'PercentGross' AND "percentBps" IS NOT NULL
        AND "flatCents" IS NULL AND "perVehicleCents" IS NULL
        AND "perMileCents" IS NULL AND "perStopCents" IS NULL)
    OR ("basis" IN ('FlatPerTrip', 'FlatPerLoad') AND "flatCents" IS NOT NULL
        AND "percentBps" IS NULL AND "perVehicleCents" IS NULL
        AND "perMileCents" IS NULL AND "perStopCents" IS NULL)
    OR ("basis" = 'PerVehicle' AND "perVehicleCents" IS NOT NULL
        AND "percentBps" IS NULL AND "flatCents" IS NULL
        AND "perMileCents" IS NULL AND "perStopCents" IS NULL)
    OR ("basis" = 'PerMile' AND "perMileCents" IS NOT NULL
        AND "percentBps" IS NULL AND "flatCents" IS NULL
        AND "perVehicleCents" IS NULL AND "perStopCents" IS NULL)
    OR ("basis" = 'PerStop' AND "perStopCents" IS NOT NULL
        AND "percentBps" IS NULL AND "flatCents" IS NULL
        AND "perVehicleCents" IS NULL AND "perMileCents" IS NULL)
    OR ("basis" = 'Hybrid'
        AND ("percentBps" IS NOT NULL OR "flatCents" IS NOT NULL
          OR "perVehicleCents" IS NOT NULL OR "perMileCents" IS NOT NULL
          OR "perStopCents" IS NOT NULL))
    OR ("basis" = 'Manual' AND "percentBps" IS NULL AND "flatCents" IS NULL
        AND "perVehicleCents" IS NULL AND "perMileCents" IS NULL
        AND "perStopCents" IS NULL)
  )
);

CREATE UNIQUE INDEX "DriverCompensationPolicy_orgId_id_key"
  ON public."DriverCompensationPolicy"("orgId", "id");
CREATE UNIQUE INDEX "DriverCompensationPolicy_active_scope_key"
  ON public."DriverCompensationPolicy"("orgId", "driverId", "executionScope")
  WHERE "effectiveTo" IS NULL;
CREATE INDEX "DriverCompensationPolicy_orgId_driverId_executionScope_effectiveFrom_idx"
  ON public."DriverCompensationPolicy"("orgId", "driverId", "executionScope", "effectiveFrom");

CREATE TABLE public."TripCompensation" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "policyId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'Draft',
  "grossBasisCents" INTEGER NOT NULL,
  "vehicleCount" INTEGER NOT NULL,
  "mileageBasisMiles" INTEGER,
  "stopCount" INTEGER NOT NULL,
  "driverPayCents" INTEGER NOT NULL,
  "contributionCents" INTEGER NOT NULL,
  "calculationSnapshot" JSONB NOT NULL,
  "confirmedAt" TIMESTAMP(3),
  "voidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TripCompensation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripCompensation_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripCompensation_trip_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TripCompensation_policy_fkey"
    FOREIGN KEY ("orgId", "policyId")
    REFERENCES public."DriverCompensationPolicy"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TripCompensation_status_check"
    CHECK ("status" IN ('Draft', 'Confirmed', 'Voided')),
  CONSTRAINT "TripCompensation_amounts_check"
    CHECK ("grossBasisCents" >= 0 AND "driverPayCents" >= 0
       AND "vehicleCount" >= 0 AND "stopCount" >= 0
       AND ("mileageBasisMiles" IS NULL OR "mileageBasisMiles" >= 0)),
  CONSTRAINT "TripCompensation_status_shape_check" CHECK (
       ("status" = 'Draft' AND "confirmedAt" IS NULL AND "voidedAt" IS NULL)
    OR ("status" = 'Confirmed' AND "confirmedAt" IS NOT NULL AND "voidedAt" IS NULL)
    OR ("status" = 'Voided' AND "confirmedAt" IS NOT NULL AND "voidedAt" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "TripCompensation_orgId_id_key"
  ON public."TripCompensation"("orgId", "id");
CREATE UNIQUE INDEX "TripCompensation_active_trip_key"
  ON public."TripCompensation"("orgId", "tripId")
  WHERE "status" <> 'Voided';
CREATE INDEX "TripCompensation_orgId_tripId_idx"
  ON public."TripCompensation"("orgId", "tripId");
CREATE INDEX "TripCompensation_orgId_status_idx"
  ON public."TripCompensation"("orgId", "status");

CREATE TABLE public."TripCompensationLoad" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripCompensationId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "allocatedGrossCentsAtConfirm" INTEGER NOT NULL,
  "voidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TripCompensationLoad_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripCompensationLoad_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripCompensationLoad_compensation_fkey"
    FOREIGN KEY ("orgId", "tripCompensationId")
    REFERENCES public."TripCompensation"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripCompensationLoad_load_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TripCompensationLoad_amount_check"
    CHECK ("allocatedGrossCentsAtConfirm" >= 0)
);

CREATE UNIQUE INDEX "TripCompensationLoad_orgId_id_key"
  ON public."TripCompensationLoad"("orgId", "id");
CREATE UNIQUE INDEX "TripCompensationLoad_orgId_tripCompensationId_loadId_key"
  ON public."TripCompensationLoad"("orgId", "tripCompensationId", "loadId");
CREATE UNIQUE INDEX "TripCompensationLoad_active_load_key"
  ON public."TripCompensationLoad"("orgId", "loadId")
  WHERE "voidedAt" IS NULL;
CREATE INDEX "TripCompensationLoad_orgId_tripCompensationId_idx"
  ON public."TripCompensationLoad"("orgId", "tripCompensationId");
CREATE INDEX "TripCompensationLoad_orgId_loadId_idx"
  ON public."TripCompensationLoad"("orgId", "loadId");

ALTER TABLE public."DriverCompensationPolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DriverCompensationPolicy" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."DriverCompensationPolicy"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."TripCompensation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripCompensation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripCompensation"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."TripCompensationLoad" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripCompensationLoad" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripCompensationLoad"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
