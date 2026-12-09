-- Durable Trip-planning candidates. This is an additive, empty-table expansion:
-- older application versions ignore both tables, so migration-before-code and
-- mixed-version operation are safe. Candidates are planning facts only and
-- have no foreign key to Order, Load, TripLoad, invoice, or settlement data.
-- Rollback before traffic may drop both tables after reverting readers; once
-- rows exist, export/preservation is required before destructive contraction.
BEGIN;

CREATE TABLE public."TripPlanningCandidate" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "tripId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'Active',
  "version" INTEGER NOT NULL DEFAULT 1,
  "label" TEXT NOT NULL,
  "reference" TEXT,
  "notes" TEXT,
  "pickupProvider" TEXT NOT NULL DEFAULT 'mapbox',
  "pickupMapboxId" TEXT NOT NULL,
  "pickupName" TEXT NOT NULL,
  "pickupAddress" TEXT,
  "pickupCity" TEXT,
  "pickupState" TEXT,
  "pickupPostalCode" TEXT,
  "pickupLocationType" TEXT,
  "pickupLatitude" DOUBLE PRECISION NOT NULL,
  "pickupLongitude" DOUBLE PRECISION NOT NULL,
  "deliveryProvider" TEXT NOT NULL DEFAULT 'mapbox',
  "deliveryMapboxId" TEXT NOT NULL,
  "deliveryName" TEXT NOT NULL,
  "deliveryAddress" TEXT,
  "deliveryCity" TEXT,
  "deliveryState" TEXT,
  "deliveryPostalCode" TEXT,
  "deliveryLocationType" TEXT,
  "deliveryLatitude" DOUBLE PRECISION NOT NULL,
  "deliveryLongitude" DOUBLE PRECISION NOT NULL,
  "provisionalGrossCents" INTEGER,
  "capacityUnits" INTEGER NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "updatedByUserId" TEXT NOT NULL,
  "dismissedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TripPlanningCandidate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripPlanningCandidate_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripPlanningCandidate_orgId_tripId_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE SET NULL ("tripId") ON UPDATE CASCADE,
  CONSTRAINT "TripPlanningCandidate_status_check"
    CHECK ("status" IN ('Active', 'Dismissed')),
  CONSTRAINT "TripPlanningCandidate_status_shape_check"
    CHECK (
      ("status" = 'Active' AND "dismissedAt" IS NULL) OR
      ("status" = 'Dismissed' AND "dismissedAt" IS NOT NULL)
    ),
  CONSTRAINT "TripPlanningCandidate_version_check"
    CHECK ("version" >= 1),
  CONSTRAINT "TripPlanningCandidate_id_check"
    CHECK ("id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CONSTRAINT "TripPlanningCandidate_text_check"
    CHECK (
      length("label") BETWEEN 1 AND 120 AND
      ("reference" IS NULL OR length("reference") BETWEEN 1 AND 191) AND
      ("notes" IS NULL OR length("notes") BETWEEN 1 AND 2000)
    ),
  CONSTRAINT "TripPlanningCandidate_provider_check"
    CHECK ("pickupProvider" = 'mapbox' AND "deliveryProvider" = 'mapbox'),
  CONSTRAINT "TripPlanningCandidate_pickup_text_check"
    CHECK (
      length("pickupMapboxId") BETWEEN 1 AND 500 AND
      length("pickupName") BETWEEN 1 AND 200 AND
      ("pickupAddress" IS NULL OR length("pickupAddress") BETWEEN 1 AND 500) AND
      ("pickupCity" IS NULL OR length("pickupCity") BETWEEN 1 AND 200) AND
      ("pickupState" IS NULL OR length("pickupState") BETWEEN 1 AND 80) AND
      ("pickupPostalCode" IS NULL OR length("pickupPostalCode") BETWEEN 1 AND 40) AND
      ("pickupLocationType" IS NULL OR length("pickupLocationType") BETWEEN 1 AND 80)
    ),
  CONSTRAINT "TripPlanningCandidate_delivery_text_check"
    CHECK (
      length("deliveryMapboxId") BETWEEN 1 AND 500 AND
      length("deliveryName") BETWEEN 1 AND 200 AND
      ("deliveryAddress" IS NULL OR length("deliveryAddress") BETWEEN 1 AND 500) AND
      ("deliveryCity" IS NULL OR length("deliveryCity") BETWEEN 1 AND 200) AND
      ("deliveryState" IS NULL OR length("deliveryState") BETWEEN 1 AND 80) AND
      ("deliveryPostalCode" IS NULL OR length("deliveryPostalCode") BETWEEN 1 AND 40) AND
      ("deliveryLocationType" IS NULL OR length("deliveryLocationType") BETWEEN 1 AND 80)
    ),
  CONSTRAINT "TripPlanningCandidate_coordinates_check"
    CHECK (
      "pickupLatitude" BETWEEN -90 AND 90 AND
      "pickupLongitude" BETWEEN -180 AND 180 AND
      "deliveryLatitude" BETWEEN -90 AND 90 AND
      "deliveryLongitude" BETWEEN -180 AND 180
    ),
  CONSTRAINT "TripPlanningCandidate_money_check"
    CHECK (
      "provisionalGrossCents" IS NULL OR
      "provisionalGrossCents" BETWEEN 0 AND 2147483647
    ),
  CONSTRAINT "TripPlanningCandidate_capacity_check"
    CHECK ("capacityUnits" BETWEEN 1 AND 12),
  CONSTRAINT "TripPlanningCandidate_actor_check"
    CHECK (
      length("createdByUserId") BETWEEN 1 AND 200 AND
      length("updatedByUserId") BETWEEN 1 AND 200
    )
);

CREATE UNIQUE INDEX "TripPlanningCandidate_orgId_id_key"
  ON public."TripPlanningCandidate"("orgId", "id");
CREATE INDEX "TripPlanningCandidate_orgId_status_createdAt_idx"
  ON public."TripPlanningCandidate"("orgId", "status", "createdAt");
CREATE INDEX "TripPlanningCandidate_orgId_tripId_status_createdAt_idx"
  ON public."TripPlanningCandidate"("orgId", "tripId", "status", "createdAt");

CREATE TABLE public."TripPlanningCandidateCommand" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "candidateId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "command" TEXT NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "expectedVersion" INTEGER,
  "versionAfter" INTEGER NOT NULL,
  "result" JSONB NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TripPlanningCandidateCommand_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripPlanningCandidateCommand_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripPlanningCandidateCommand_orgId_candidateId_fkey"
    FOREIGN KEY ("orgId", "candidateId")
    REFERENCES public."TripPlanningCandidate"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripPlanningCandidateCommand_command_check"
    CHECK ("command" IN ('create', 'update', 'attach', 'dismiss')),
  CONSTRAINT "TripPlanningCandidateCommand_hash_check"
    CHECK ("payloadHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "TripPlanningCandidateCommand_request_check"
    CHECK (
      length("requestId") BETWEEN 1 AND 191 AND
      length("actorUserId") BETWEEN 1 AND 200
    ),
  CONSTRAINT "TripPlanningCandidateCommand_version_check"
    CHECK (
      ("command" = 'create' AND "expectedVersion" IS NULL AND "versionAfter" = 1) OR
      ("command" <> 'create' AND "expectedVersion" >= 1 AND "versionAfter" = "expectedVersion" + 1)
    ),
  CONSTRAINT "TripPlanningCandidateCommand_result_check"
    CHECK (jsonb_typeof("result") = 'object')
);

CREATE UNIQUE INDEX "TripPlanningCandidateCommand_orgId_id_key"
  ON public."TripPlanningCandidateCommand"("orgId", "id");
CREATE UNIQUE INDEX "TripPlanningCandidateCommand_orgId_requestId_key"
  ON public."TripPlanningCandidateCommand"("orgId", "requestId");
CREATE INDEX "TripPlanningCandidateCommand_orgId_candidateId_createdAt_idx"
  ON public."TripPlanningCandidateCommand"("orgId", "candidateId", "createdAt");

ALTER TABLE public."TripPlanningCandidate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripPlanningCandidate" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripPlanningCandidate"
  FOR SELECT USING ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_insert ON public."TripPlanningCandidate"
  FOR INSERT WITH CHECK ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_update ON public."TripPlanningCandidate"
  FOR UPDATE
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

-- Candidate commands are append-only. There is deliberately no UPDATE or
-- DELETE policy: request identity and its stored receipt never change.
ALTER TABLE public."TripPlanningCandidateCommand" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripPlanningCandidateCommand" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripPlanningCandidateCommand"
  FOR SELECT USING ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_insert ON public."TripPlanningCandidateCommand"
  FOR INSERT WITH CHECK ("orgId" = current_setting('app.current_org', true));

COMMIT;
