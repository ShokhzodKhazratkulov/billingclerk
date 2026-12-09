-- Proactive Trip opportunity watches and in-app alerts. Additive expansion only:
-- older application versions ignore both empty tables, so migration-before-code
-- and mixed-version rollout are safe. There is no email, push, or marketplace
-- delivery substrate in this schema.
BEGIN;

CREATE TABLE public."TripOpportunityWatch" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "cadenceMinutes" INTEGER NOT NULL DEFAULT 60,
  "maxIncrementalDistanceMeters" INTEGER NOT NULL DEFAULT 402336,
  "minGrossPerIncrementalMileCents" INTEGER NOT NULL DEFAULT 200,
  "minConfirmedGrossCents" INTEGER,
  "minDeadheadReductionMeters" INTEGER,
  "maxAlertsPerRun" INTEGER NOT NULL DEFAULT 3,
  "alertTtlMinutes" INTEGER NOT NULL DEFAULT 1440,
  "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastRunAt" TIMESTAMP(3),
  "lastRunResultCode" TEXT,
  "lastAlertCount" INTEGER,
  "leaseUntil" TIMESTAMP(3),
  "leaseOwner" TEXT,
  "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdByUserId" TEXT NOT NULL,
  "updatedByUserId" TEXT NOT NULL,
  "disabledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TripOpportunityWatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripOpportunityWatch_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripOpportunityWatch_orgId_tripId_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripOpportunityWatch_cadenceMinutes_check"
    CHECK ("cadenceMinutes" BETWEEN 15 AND 1440),
  CONSTRAINT "TripOpportunityWatch_maxDistance_check"
    CHECK ("maxIncrementalDistanceMeters" BETWEEN 1 AND 1609344),
  CONSTRAINT "TripOpportunityWatch_minGrossPerMile_check"
    CHECK ("minGrossPerIncrementalMileCents" BETWEEN 0 AND 100000),
  CONSTRAINT "TripOpportunityWatch_minGross_check"
    CHECK ("minConfirmedGrossCents" IS NULL OR "minConfirmedGrossCents" BETWEEN 0 AND 100000000),
  CONSTRAINT "TripOpportunityWatch_minDeadhead_check"
    CHECK ("minDeadheadReductionMeters" IS NULL OR "minDeadheadReductionMeters" BETWEEN 0 AND 1609344),
  CONSTRAINT "TripOpportunityWatch_maxAlerts_check"
    CHECK ("maxAlertsPerRun" BETWEEN 1 AND 5),
  CONSTRAINT "TripOpportunityWatch_ttl_check"
    CHECK ("alertTtlMinutes" BETWEEN 60 AND 10080),
  CONSTRAINT "TripOpportunityWatch_version_check"
    CHECK ("version" >= 1),
  CONSTRAINT "TripOpportunityWatch_failures_check"
    CHECK ("consecutiveFailures" >= 0),
  CONSTRAINT "TripOpportunityWatch_actor_shape_check"
    CHECK (
      length("createdByUserId") BETWEEN 1 AND 200 AND
      length("updatedByUserId") BETWEEN 1 AND 200
    ),
  CONSTRAINT "TripOpportunityWatch_enabled_shape_check"
    CHECK (
      ("enabled" = true AND "disabledAt" IS NULL) OR
      ("enabled" = false AND "disabledAt" IS NOT NULL)
    ),
  CONSTRAINT "TripOpportunityWatch_lease_shape_check"
    CHECK (
      ("leaseUntil" IS NULL AND "leaseOwner" IS NULL) OR
      ("leaseUntil" IS NOT NULL AND length("leaseOwner") BETWEEN 1 AND 200)
    ),
  CONSTRAINT "TripOpportunityWatch_resultCode_check"
    CHECK ("lastRunResultCode" IS NULL OR "lastRunResultCode" IN (
      'alerted',
      'no_match',
      'trip_unavailable',
      'source_invalid',
      'config_invalid',
      'provider_unavailable',
      'rate_limited',
      'stale',
      'feature_disabled'
    )),
  CONSTRAINT "TripOpportunityWatch_run_shape_check"
    CHECK (
      ("lastRunAt" IS NULL AND "lastRunResultCode" IS NULL AND "lastAlertCount" IS NULL) OR
      ("lastRunAt" IS NOT NULL AND "lastRunResultCode" IS NOT NULL AND
       "lastAlertCount" BETWEEN 0 AND 5)
    )
);

CREATE UNIQUE INDEX "TripOpportunityWatch_orgId_id_key"
  ON public."TripOpportunityWatch"("orgId", "id");
CREATE UNIQUE INDEX "TripOpportunityWatch_orgId_tripId_key"
  ON public."TripOpportunityWatch"("orgId", "tripId");
CREATE INDEX "TripOpportunityWatch_orgId_enabled_nextRunAt_idx"
  ON public."TripOpportunityWatch"("orgId", "enabled", "nextRunAt");
CREATE INDEX "TripOpportunityWatch_orgId_leaseUntil_idx"
  ON public."TripOpportunityWatch"("orgId", "leaseUntil");

CREATE TABLE public."TripOpportunityAlert" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "watchId" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "watchVersion" INTEGER NOT NULL,
  "tripVersion" INTEGER NOT NULL,
  "alertFingerprint" TEXT NOT NULL,
  "sourceFingerprint" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL DEFAULT 'available_haulspan_loads',
  "provider" TEXT NOT NULL DEFAULT 'mapbox',
  "status" TEXT NOT NULL DEFAULT 'New',
  "version" INTEGER NOT NULL DEFAULT 1,
  "rank" INTEGER NOT NULL,
  "pickupInsertIndex" INTEGER NOT NULL,
  "deliveryInsertIndex" INTEGER NOT NULL,
  "incrementalDistanceMeters" INTEGER NOT NULL,
  "incrementalDurationSeconds" INTEGER NOT NULL,
  "deadheadReductionMeters" INTEGER,
  "emptySlotMeterUnitsReduction" INTEGER,
  "confirmedGrossCents" INTEGER NOT NULL,
  "incrementalContributionCents" INTEGER,
  "grossPerIncrementalMileCents" INTEGER NOT NULL,
  "contributionPerIncrementalMileCents" INTEGER,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "viewedAt" TIMESTAMP(3),
  "dismissedAt" TIMESTAMP(3),
  "acceptedAt" TIMESTAMP(3),
  "expiredAt" TIMESTAMP(3),
  "statusChangedByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TripOpportunityAlert_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripOpportunityAlert_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripOpportunityAlert_orgId_watchId_fkey"
    FOREIGN KEY ("orgId", "watchId") REFERENCES public."TripOpportunityWatch"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripOpportunityAlert_orgId_tripId_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripOpportunityAlert_orgId_loadId_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripOpportunityAlert_fingerprint_check"
    CHECK (
      "alertFingerprint" ~ '^[a-f0-9]{64}$' AND
      "sourceFingerprint" ~ '^[a-f0-9]{64}$'
    ),
  CONSTRAINT "TripOpportunityAlert_source_check"
    CHECK ("sourceType" = 'available_haulspan_loads' AND "provider" = 'mapbox'),
  CONSTRAINT "TripOpportunityAlert_status_check"
    CHECK ("status" IN ('New', 'Viewed', 'Dismissed', 'Accepted', 'Expired')),
  CONSTRAINT "TripOpportunityAlert_version_check"
    CHECK ("version" >= 1 AND "watchVersion" >= 1 AND "tripVersion" >= 0),
  CONSTRAINT "TripOpportunityAlert_rank_check"
    CHECK ("rank" BETWEEN 1 AND 5),
  CONSTRAINT "TripOpportunityAlert_insertion_check"
    CHECK (
      "pickupInsertIndex" BETWEEN 0 AND 250 AND
      "deliveryInsertIndex" BETWEEN 1 AND 250 AND
      "pickupInsertIndex" < "deliveryInsertIndex"
    ),
  CONSTRAINT "TripOpportunityAlert_route_metrics_check"
    CHECK (
      "incrementalDistanceMeters" BETWEEN 0 AND 2000000000 AND
      "incrementalDurationSeconds" BETWEEN 0 AND 2000000000 AND
      ("deadheadReductionMeters" IS NULL OR "deadheadReductionMeters" BETWEEN -2000000000 AND 2000000000) AND
      ("emptySlotMeterUnitsReduction" IS NULL OR "emptySlotMeterUnitsReduction" BETWEEN -2000000000 AND 2000000000)
    ),
  CONSTRAINT "TripOpportunityAlert_money_metrics_check"
    CHECK (
      "confirmedGrossCents" BETWEEN 0 AND 100000000 AND
      "grossPerIncrementalMileCents" BETWEEN 0 AND 1000000 AND
      ("incrementalContributionCents" IS NULL OR "incrementalContributionCents" BETWEEN -100000000 AND 100000000) AND
      ("contributionPerIncrementalMileCents" IS NULL OR "contributionPerIncrementalMileCents" BETWEEN -1000000 AND 1000000)
    ),
  CONSTRAINT "TripOpportunityAlert_expiry_check"
    CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "TripOpportunityAlert_status_shape_check"
    CHECK (
      ("status" = 'New' AND "viewedAt" IS NULL AND "dismissedAt" IS NULL AND
       "acceptedAt" IS NULL AND "expiredAt" IS NULL AND "statusChangedByUserId" IS NULL) OR
      ("status" = 'Viewed' AND "viewedAt" IS NOT NULL AND "dismissedAt" IS NULL AND
       "acceptedAt" IS NULL AND "expiredAt" IS NULL AND length("statusChangedByUserId") BETWEEN 1 AND 200) OR
      ("status" = 'Dismissed' AND "viewedAt" IS NOT NULL AND "dismissedAt" IS NOT NULL AND
       "acceptedAt" IS NULL AND "expiredAt" IS NULL AND length("statusChangedByUserId") BETWEEN 1 AND 200) OR
      ("status" = 'Accepted' AND "viewedAt" IS NOT NULL AND "dismissedAt" IS NULL AND
       "acceptedAt" IS NOT NULL AND "expiredAt" IS NULL AND length("statusChangedByUserId") BETWEEN 1 AND 200) OR
      ("status" = 'Expired' AND "dismissedAt" IS NULL AND "acceptedAt" IS NULL AND
       "expiredAt" IS NOT NULL AND "statusChangedByUserId" IS NULL)
    )
);

CREATE UNIQUE INDEX "TripOpportunityAlert_orgId_id_key"
  ON public."TripOpportunityAlert"("orgId", "id");
CREATE UNIQUE INDEX "TripOpportunityAlert_orgId_alertFingerprint_key"
  ON public."TripOpportunityAlert"("orgId", "alertFingerprint");
-- An unresolved alert suppresses repeat noise for the same watch/load. Dismiss,
-- accept, or expiry releases the slot; the full fingerprint unique still makes
-- an identical source snapshot an idempotent no-op forever.
CREATE UNIQUE INDEX "TripOpportunityAlert_active_watch_load_key"
  ON public."TripOpportunityAlert"("orgId", "watchId", "loadId")
  WHERE "status" IN ('New', 'Viewed');
CREATE INDEX "TripOpportunityAlert_orgId_watchId_loadId_idx"
  ON public."TripOpportunityAlert"("orgId", "watchId", "loadId");
CREATE INDEX "TripOpportunityAlert_orgId_status_createdAt_idx"
  ON public."TripOpportunityAlert"("orgId", "status", "createdAt");
CREATE INDEX "TripOpportunityAlert_orgId_tripId_status_createdAt_idx"
  ON public."TripOpportunityAlert"("orgId", "tripId", "status", "createdAt");
CREATE INDEX "TripOpportunityAlert_orgId_watchId_createdAt_idx"
  ON public."TripOpportunityAlert"("orgId", "watchId", "createdAt");
CREATE INDEX "TripOpportunityAlert_orgId_expiresAt_idx"
  ON public."TripOpportunityAlert"("orgId", "expiresAt");

-- Runtime roles may read, insert, and update their tenant rows. No DELETE
-- policy exists: watch disablement and alert terminal states preserve history.
ALTER TABLE public."TripOpportunityWatch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripOpportunityWatch" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripOpportunityWatch"
  FOR SELECT USING ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_insert ON public."TripOpportunityWatch"
  FOR INSERT WITH CHECK ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_update ON public."TripOpportunityWatch"
  FOR UPDATE
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

ALTER TABLE public."TripOpportunityAlert" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripOpportunityAlert" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripOpportunityAlert"
  FOR SELECT USING ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_insert ON public."TripOpportunityAlert"
  FOR INSERT WITH CHECK ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_update ON public."TripOpportunityAlert"
  FOR UPDATE
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

COMMIT;
