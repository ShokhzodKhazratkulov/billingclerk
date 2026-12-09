-- FLT-2′ (Wave D): shop work orders — WorkOrder + WorkOrderLine, and the
-- nullable PtiDefect.workOrderId handoff (REF §4.3 "PTI defect → work order").
--
-- Purely ADDITIVE: two new tenant-owned tables and one nullable column on
-- PtiDefect; no existing row is touched, no existing column changes type or
-- nullability, nothing is dropped or renamed (C-65's expand/contract window
-- does not apply). Production census before this migration (plan §0.5,
-- 2026-08-28; scorecard 2026-09-07): Truck = 3, Trailer = 3, PtiInspection =
-- 0, PtiDefect = 0 — every table below starts at 0 rows by construction.
--
-- Mirrors 20260830110000_roadside_register (two-table hand-written migration
-- in BEGIN/COMMIT, composite tenant FKs, CHECK style, RLS trio verbatim) and
-- its PostgreSQL 15 column-list SET NULL form for the PtiDefect pointer.
--
-- WHY truckId / trailerId ARE RESTRICT (C-28). A work order is the unit's
-- cost history — the printable per-repair record a DOT auditor and the
-- per-unit CPM both read. Truck/Trailer have NO delete route
-- (src/app/api/fleet/route.ts); retirement is `archivedAt`, and an archived
-- unit keeps its history. The Restrict is asserted at the database by
-- work-order-checks.db.test.ts.
--
-- WHY PtiDefect.workOrderId IS COLUMN-LIST SET NULL. A work order is CONTEXT
-- for a defect's repair, not the retention artefact (the defect is). Deleting
-- a work order (there is no delete route; void is the tombstone) must not
-- take the defect along, and a bare `ON DELETE SET NULL` on a composite
-- (orgId, workOrderId) key would null orgId too (23502). PostgreSQL 15's
-- column-list form clears only the pointer. Prisma cannot emit it, so it is
-- written by hand here.
--
-- WHY totalCents IS A COLUMN AT ALL. Server-derived from WorkOrderLine
-- (src/lib/maintenance/derive.ts) under the order row's FOR UPDATE on every
-- line write; stored so the register list and the per-unit cost roll-up are
-- one indexed query each, refused on the wire (C-2), and CHECKed >= 0.
--
-- LOCKSTEP: src/lib/maintenance/maintenance-lockstep.test.ts resolves the
-- LATEST migration that DEFINES each CHECK below and asserts set equality
-- with src/lib/maintenance/vocabulary.ts (statuses, line kinds, the number
-- pattern, the numeric caps). Widen by DROP + re-ADD in a NEW migration.
--
-- ROLLBACK: before any row exists, DROP the PtiDefect FK + column, then
-- WorkOrderLine, then WorkOrder. Once rows exist, export first.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'work orders migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

CREATE TABLE public."WorkOrder" (
  "id"                  TEXT NOT NULL,
  "orgId"               TEXT NOT NULL,
  "number"              TEXT NOT NULL,
  "truckId"             TEXT,
  "trailerId"           TEXT,
  "status"              TEXT NOT NULL DEFAULT 'Open',
  -- Day-grain, UTC midnight (date-utils.ts only).
  "openedOn"            TIMESTAMP(3) NOT NULL,
  "completedOn"         TIMESTAMP(3),
  -- Whole miles / whole hours at service. Not money.
  "odometerAtOpen"      INTEGER,
  "odometerAtClose"     INTEGER,
  "engineHoursAtOpen"   INTEGER,
  "engineHoursAtClose"  INTEGER,
  "summary"             TEXT NOT NULL,
  "vendorName"          TEXT,
  "vendorInvoiceNumber" TEXT,
  "notes"               TEXT,
  -- SERVER-DERIVED from WorkOrderLine (derive.ts). Refused on the wire.
  "totalCents"          INTEGER NOT NULL DEFAULT 0,
  "voidedAt"            TIMESTAMP(3),
  "voidReason"          TEXT,
  -- Session email snapshot at create (D-9 convention), never a user id.
  "createdByEmail"      TEXT,
  "version"             INTEGER NOT NULL DEFAULT 0,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "WorkOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkOrder_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Retention: Restrict, not Cascade (header).
  CONSTRAINT "WorkOrder_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "WorkOrder_orgId_trailerId_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  -- Mirrors WORK_ORDER_STATUSES in vocabulary.ts.
  CONSTRAINT "WorkOrder_status_check"
    CHECK ("status" IN ('Open', 'InProgress', 'Completed', 'Voided')),
  -- Exactly ONE unit: a work order is for a truck or for a trailer, never
  -- both and never neither (the composite FKs are vacuous for NULLs).
  CONSTRAINT "WorkOrder_unit_check"
    CHECK ((("truckId" IS NOT NULL)::int + ("trailerId" IS NOT NULL)::int) = 1),
  -- The completion stamp travels with the status in BOTH directions:
  -- Completed ⇒ completedOn set; anything else ⇒ completedOn cleared (reopen
  -- clears it). Voided ⇔ voidedAt set; a reason needs a void.
  CONSTRAINT "WorkOrder_completion_check"
    CHECK (("status" = 'Completed') = ("completedOn" IS NOT NULL)),
  CONSTRAINT "WorkOrder_void_check"
    CHECK (
      (("status" = 'Voided') = ("voidedAt" IS NOT NULL)) AND
      ("voidReason" IS NULL OR "voidedAt" IS NOT NULL)
    ),
  CONSTRAINT "WorkOrder_total_check"
    CHECK ("totalCents" >= 0),
  -- Mirrors MAX_ODOMETER_MILES / MAX_ENGINE_HOURS in vocabulary.ts.
  CONSTRAINT "WorkOrder_odometer_check"
    CHECK (
      ("odometerAtOpen"  IS NULL OR "odometerAtOpen"  BETWEEN 0 AND 2000000) AND
      ("odometerAtClose" IS NULL OR "odometerAtClose" BETWEEN 0 AND 2000000)
    ),
  CONSTRAINT "WorkOrder_engineHours_check"
    CHECK (
      ("engineHoursAtOpen"  IS NULL OR "engineHoursAtOpen"  BETWEEN 0 AND 200000) AND
      ("engineHoursAtClose" IS NULL OR "engineHoursAtClose" BETWEEN 0 AND 200000)
    ),
  -- Mirrors WORK_ORDER_NUMBER_PATTERN in vocabulary.ts (server-minted).
  CONSTRAINT "WorkOrder_number_check"
    CHECK ("number" ~ '^WO-[0-9]{5,}$'),
  -- Mirrors WORK_ORDER_TEXT_LIMITS in vocabulary.ts.
  CONSTRAINT "WorkOrder_text_check"
    CHECK (
      length("summary") BETWEEN 1 AND 200 AND
      ("vendorName"          IS NULL OR length("vendorName")          BETWEEN 1 AND 120) AND
      ("vendorInvoiceNumber" IS NULL OR length("vendorInvoiceNumber") BETWEEN 1 AND 60)  AND
      ("notes"               IS NULL OR length("notes")               BETWEEN 1 AND 4000) AND
      ("voidReason"          IS NULL OR length("voidReason")          BETWEEN 1 AND 500)  AND
      ("createdByEmail"      IS NULL OR length("createdByEmail")      BETWEEN 1 AND 200)
    )
);

CREATE UNIQUE INDEX "WorkOrder_orgId_id_key" ON public."WorkOrder"("orgId", "id");
CREATE UNIQUE INDEX "WorkOrder_orgId_number_key" ON public."WorkOrder"("orgId", "number");
CREATE INDEX "WorkOrder_orgId_status_idx" ON public."WorkOrder"("orgId", "status");
CREATE INDEX "WorkOrder_orgId_openedOn_idx" ON public."WorkOrder"("orgId", "openedOn");
CREATE INDEX "WorkOrder_orgId_truckId_openedOn_idx" ON public."WorkOrder"("orgId", "truckId", "openedOn");
CREATE INDEX "WorkOrder_orgId_trailerId_openedOn_idx" ON public."WorkOrder"("orgId", "trailerId", "openedOn");

CREATE TABLE public."WorkOrderLine" (
  "id"                 TEXT NOT NULL,
  "orgId"              TEXT NOT NULL,
  "workOrderId"        TEXT NOT NULL,
  "kind"               TEXT NOT NULL,
  "serviceKey"         TEXT,
  "description"        TEXT NOT NULL,
  -- Integer HUNDREDTHS of a unit (1.50 h → 150). Never a float.
  "quantityHundredths" INTEGER NOT NULL DEFAULT 100,
  "unitCents"          INTEGER NOT NULL DEFAULT 0,
  "sortOrder"          INTEGER NOT NULL DEFAULT 0,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL,

  CONSTRAINT "WorkOrderLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkOrderLine_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "WorkOrderLine_orgId_workOrderId_fkey"
    FOREIGN KEY ("orgId", "workOrderId") REFERENCES public."WorkOrder"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Mirrors WORK_ORDER_LINE_KINDS in vocabulary.ts.
  CONSTRAINT "WorkOrderLine_kind_check"
    CHECK ("kind" IN ('Labor', 'Part', 'Fee')),
  -- Mirrors MAX_QUANTITY_HUNDREDTHS / MAX_UNIT_CENTS in vocabulary.ts.
  CONSTRAINT "WorkOrderLine_quantity_check"
    CHECK ("quantityHundredths" BETWEEN 1 AND 100000000),
  CONSTRAINT "WorkOrderLine_unitCents_check"
    CHECK ("unitCents" BETWEEN 0 AND 100000000),
  CONSTRAINT "WorkOrderLine_text_check"
    CHECK (
      length("description") BETWEEN 1 AND 200 AND
      ("serviceKey" IS NULL OR length("serviceKey") BETWEEN 1 AND 60)
    )
);

CREATE UNIQUE INDEX "WorkOrderLine_orgId_id_key" ON public."WorkOrderLine"("orgId", "id");
CREATE INDEX "WorkOrderLine_orgId_workOrderId_idx" ON public."WorkOrderLine"("orgId", "workOrderId");

-- The DVIR → work order handoff. Nullable: a defect may be repaired with no
-- order; an order may carry no defect. Column-list SET NULL (header).
ALTER TABLE public."PtiDefect" ADD COLUMN "workOrderId" TEXT;
ALTER TABLE public."PtiDefect"
  ADD CONSTRAINT "PtiDefect_orgId_workOrderId_fkey"
  FOREIGN KEY ("orgId", "workOrderId") REFERENCES public."WorkOrder"("orgId", "id")
  ON DELETE SET NULL ("workOrderId") ON UPDATE CASCADE;
CREATE INDEX "PtiDefect_orgId_workOrderId_idx" ON public."PtiDefect"("orgId", "workOrderId");

ALTER TABLE public."WorkOrder" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."WorkOrder" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."WorkOrder"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."WorkOrderLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."WorkOrderLine" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."WorkOrderLine"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
