-- Trip Operations Phase 6: durable, tenant-scoped pilot surface telemetry.
--
-- This table is deliberately separate from AuditLog. A page view is product
-- adoption evidence, not a mutation/compliance receipt, and G-6 needs a narrow
-- indexed scan that distinguishes the Trip board from Dispatch Week.
--
-- Additive and empty at deploy. No GRANT: owner default privileges cover the
-- runtime role and an explicit role reference would break shadow databases.
BEGIN;

CREATE TABLE public."TripPilotEvent" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "surface" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TripPilotEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TripPilotEvent_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TripPilotEvent_surface_check"
    CHECK ("surface" IN ('TripBoard', 'DispatchWeek'))
);

CREATE UNIQUE INDEX "TripPilotEvent_orgId_eventId_key"
  ON public."TripPilotEvent"("orgId", "eventId");
CREATE INDEX "TripPilotEvent_orgId_surface_createdAt_idx"
  ON public."TripPilotEvent"("orgId", "surface", "createdAt");
CREATE INDEX "TripPilotEvent_orgId_userId_surface_createdAt_idx"
  ON public."TripPilotEvent"("orgId", "userId", "surface", "createdAt");

ALTER TABLE public."TripPilotEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TripPilotEvent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."TripPilotEvent"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

COMMIT;
