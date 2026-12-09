-- Privacy-minimized Trip usability telemetry. This is an additive/empty-table
-- expansion: older application versions ignore it, so mixed-version rollout is
-- safe. Rollback before traffic may drop the table after reverting readers;
-- once events exist, preserving/exporting them is required before any separately
-- authorized destructive contraction.
BEGIN;

CREATE TABLE public."TripExperienceEvent" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "sessionId" TEXT,
  "tripId" TEXT,
  "eventName" TEXT NOT NULL,
  "resultCode" TEXT NOT NULL,
  "durationMs" INTEGER,
  "loadCount" INTEGER,
  "candidateCount" INTEGER,
  "stopCount" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TripExperienceEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripExperienceEvent_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripExperienceEvent_orgId_tripId_fkey"
    FOREIGN KEY ("orgId", "tripId") REFERENCES public."Trip"("orgId", "id")
    ON DELETE SET NULL ("tripId") ON UPDATE CASCADE,
  CONSTRAINT "TripExperienceEvent_eventId_uuid_check"
    CHECK ("eventId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  CONSTRAINT "TripExperienceEvent_sessionId_uuid_check"
    CHECK (
      "sessionId" IS NULL OR
      "sessionId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ),
  CONSTRAINT "TripExperienceEvent_eventName_check"
    CHECK ("eventName" IN (
      'workspace_opened',
      'scenario_started',
      'booked_load_selection_changed',
      'candidate_changed',
      'scenario_preview_completed',
      'scenario_route_completed',
      'scenario_commit_completed',
      'route_optimization_completed',
      'opportunity_match_reviewed',
      'assignment_recommendation_reviewed',
      'late_stop_risk_reviewed'
    )),
  CONSTRAINT "TripExperienceEvent_resultCode_check"
    CHECK ("resultCode" IN (
      'shown',
      'started',
      'selected',
      'deselected',
      'added',
      'removed',
      'succeeded',
      'validation_failed',
      'stale',
      'failed',
      'incomplete',
      'rate_limited',
      'unchanged',
      'accepted',
      'dismissed',
      'no_results',
      'unavailable'
    )),
  CONSTRAINT "TripExperienceEvent_event_result_check"
    CHECK (
      ("eventName" = 'workspace_opened' AND "resultCode" = 'shown') OR
      ("eventName" = 'scenario_started' AND "resultCode" = 'started') OR
      ("eventName" = 'booked_load_selection_changed' AND "resultCode" IN ('selected', 'deselected')) OR
      ("eventName" = 'candidate_changed' AND "resultCode" IN ('added', 'removed')) OR
      ("eventName" = 'scenario_preview_completed' AND "resultCode" IN ('succeeded', 'validation_failed', 'stale', 'failed')) OR
      ("eventName" = 'scenario_route_completed' AND "resultCode" IN ('succeeded', 'incomplete', 'stale', 'rate_limited', 'failed')) OR
      ("eventName" = 'scenario_commit_completed' AND "resultCode" IN ('succeeded', 'validation_failed', 'stale', 'failed')) OR
      ("eventName" = 'route_optimization_completed' AND "resultCode" IN ('succeeded', 'unchanged', 'stale', 'failed')) OR
      ("eventName" = 'opportunity_match_reviewed' AND "resultCode" IN ('shown', 'accepted', 'dismissed', 'no_results')) OR
      ("eventName" = 'assignment_recommendation_reviewed' AND "resultCode" IN ('shown', 'accepted', 'dismissed', 'unavailable')) OR
      ("eventName" = 'late_stop_risk_reviewed' AND "resultCode" IN ('shown', 'dismissed', 'unavailable'))
    ),
  CONSTRAINT "TripExperienceEvent_durationMs_check"
    CHECK ("durationMs" IS NULL OR "durationMs" BETWEEN 0 AND 3600000),
  CONSTRAINT "TripExperienceEvent_loadCount_check"
    CHECK ("loadCount" IS NULL OR "loadCount" BETWEEN 0 AND 250),
  CONSTRAINT "TripExperienceEvent_candidateCount_check"
    CHECK ("candidateCount" IS NULL OR "candidateCount" BETWEEN 0 AND 12),
  CONSTRAINT "TripExperienceEvent_stopCount_check"
    CHECK ("stopCount" IS NULL OR "stopCount" BETWEEN 0 AND 250)
);

CREATE UNIQUE INDEX "TripExperienceEvent_orgId_eventId_key"
  ON public."TripExperienceEvent"("orgId", "eventId");
CREATE INDEX "TripExperienceEvent_orgId_eventName_resultCode_createdAt_idx"
  ON public."TripExperienceEvent"("orgId", "eventName", "resultCode", "createdAt");
CREATE INDEX "TripExperienceEvent_orgId_userId_createdAt_idx"
  ON public."TripExperienceEvent"("orgId", "userId", "createdAt");
CREATE INDEX "TripExperienceEvent_orgId_sessionId_createdAt_idx"
  ON public."TripExperienceEvent"("orgId", "sessionId", "createdAt");
CREATE INDEX "TripExperienceEvent_orgId_tripId_createdAt_idx"
  ON public."TripExperienceEvent"("orgId", "tripId", "createdAt");

ALTER TABLE public."TripExperienceEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripExperienceEvent" FORCE ROW LEVEL SECURITY;

-- Product telemetry is append-only for the runtime role: tenant reads and
-- tenant inserts are allowed; no UPDATE or DELETE policy exists.
CREATE POLICY tenant_isolation ON public."TripExperienceEvent"
  FOR SELECT
  USING ("orgId" = current_setting('app.current_org', true));
CREATE POLICY tenant_insert ON public."TripExperienceEvent"
  FOR INSERT
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

COMMIT;
