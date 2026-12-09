-- FLT-4′ (Wave D): preventive-maintenance schedules — MaintenanceSchedule.
--
-- Purely ADDITIVE: one new tenant-owned table; nothing existing is touched.
-- Every row starts at 0 by construction (plan §0.5 census; scorecard
-- 2026-09-07). Mirrors 20260907120000_work_orders (hand-written, BEGIN/
-- COMMIT, composite tenant FKs, CHECK style, RLS trio, column-list SET NULL).
--
-- WHY next-due IS NOT A COLUMN. Due state is a function of lastService*,
-- the intervals and the unit's LATEST odometer reading, which changes with
-- every DVIR and every completed work order; storing it would create a
-- second authority that goes stale between writes (C-31). It is computed on
-- read (schedules-derive.ts), and the only stored facts are the ones a
-- human or a work order established.
--
-- WHY truckId / trailerId ARE RESTRICT: same retention argument as
-- WorkOrder — a unit keeps its service history; units are retired via
-- archivedAt, never deleted. WHY lastWorkOrderId IS COLUMN-LIST SET NULL:
-- the order is context for the last service, not the schedule's identity.
--
-- LOCKSTEP: maintenance-lockstep.test.ts asserts the numeric caps and text
-- limits against src/lib/maintenance/vocabulary.ts.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'maintenance schedules migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."MaintenanceSchedule" (
  "id"                  TEXT NOT NULL,
  "orgId"               TEXT NOT NULL,
  "truckId"             TEXT,
  "trailerId"           TEXT,
  "serviceKey"          TEXT NOT NULL,
  "label"               TEXT,
  -- Whole miles / whole days. Not money.
  "intervalMiles"       INTEGER,
  "intervalDays"        INTEGER,
  -- Day-grain, UTC midnight (date-utils.ts only).
  "lastServiceOn"       TIMESTAMP(3),
  "lastServiceOdometer" INTEGER,
  "lastWorkOrderId"     TEXT,
  "active"              BOOLEAN NOT NULL DEFAULT true,
  "notes"               TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "MaintenanceSchedule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MaintenanceSchedule_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MaintenanceSchedule_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MaintenanceSchedule_orgId_trailerId_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MaintenanceSchedule_orgId_lastWorkOrderId_fkey"
    FOREIGN KEY ("orgId", "lastWorkOrderId") REFERENCES public."WorkOrder"("orgId", "id")
    ON DELETE SET NULL ("lastWorkOrderId") ON UPDATE CASCADE,

  -- Exactly ONE unit.
  CONSTRAINT "MaintenanceSchedule_unit_check"
    CHECK ((("truckId" IS NOT NULL)::int + ("trailerId" IS NOT NULL)::int) = 1),
  -- Days OR miles OR both — never neither (a schedule with no interval is
  -- not a schedule).
  CONSTRAINT "MaintenanceSchedule_interval_check"
    CHECK ("intervalMiles" IS NOT NULL OR "intervalDays" IS NOT NULL),
  -- Mirrors MAX_INTERVAL_MILES / MAX_INTERVAL_DAYS / MAX_ODOMETER_MILES in vocabulary.ts.
  CONSTRAINT "MaintenanceSchedule_ranges_check"
    CHECK (
      ("intervalMiles"       IS NULL OR "intervalMiles"       BETWEEN 1 AND 1000000) AND
      ("intervalDays"        IS NULL OR "intervalDays"        BETWEEN 1 AND 3650)    AND
      ("lastServiceOdometer" IS NULL OR "lastServiceOdometer" BETWEEN 0 AND 2000000)
    ),
  -- Mirrors SCHEDULE_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "MaintenanceSchedule_text_check"
    CHECK (
      length("serviceKey") BETWEEN 1 AND 60 AND
      ("label" IS NULL OR length("label") BETWEEN 1 AND 120) AND
      ("notes" IS NULL OR length("notes") BETWEEN 1 AND 2000)
    )
);

CREATE UNIQUE INDEX "MaintenanceSchedule_orgId_id_key" ON public."MaintenanceSchedule"("orgId", "id");
-- One ACTIVE schedule per (unit, service): a retired schedule frees the slot
-- (PARTIAL, C-1 — the same shape as the fleet unit-number uniques).
CREATE UNIQUE INDEX "MaintenanceSchedule_orgId_truckId_serviceKey_active_key"
  ON public."MaintenanceSchedule"("orgId", "truckId", "serviceKey") WHERE "active" AND "truckId" IS NOT NULL;
CREATE UNIQUE INDEX "MaintenanceSchedule_orgId_trailerId_serviceKey_active_key"
  ON public."MaintenanceSchedule"("orgId", "trailerId", "serviceKey") WHERE "active" AND "trailerId" IS NOT NULL;
CREATE INDEX "MaintenanceSchedule_orgId_truckId_idx" ON public."MaintenanceSchedule"("orgId", "truckId");
CREATE INDEX "MaintenanceSchedule_orgId_trailerId_idx" ON public."MaintenanceSchedule"("orgId", "trailerId");
CREATE INDEX "MaintenanceSchedule_orgId_active_idx" ON public."MaintenanceSchedule"("orgId", "active");
CREATE INDEX "MaintenanceSchedule_orgId_lastWorkOrderId_idx" ON public."MaintenanceSchedule"("orgId", "lastWorkOrderId");

ALTER TABLE public."MaintenanceSchedule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MaintenanceSchedule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."MaintenanceSchedule"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
