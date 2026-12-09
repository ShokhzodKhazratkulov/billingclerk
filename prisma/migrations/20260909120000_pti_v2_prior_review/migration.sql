-- PTI v2 — walk-order template rollout + the 49 CFR 396.13 prior-report review.
--
-- PURELY ADDITIVE (C-65 expand/contract): one new column on two existing
-- tables and one new tenant table. NOTHING is dropped or renamed here — the
-- v1 checklist content stays active for one release so an offline phone
-- holding a v1 draft can still submit it. Retiring v1 is the NEXT release.
--
-- `prisma migrate dev --create-only` was run against the LOCAL throwaway DB
-- (mobile_gate) and its output was DISCARDED: the generated file carried ~60
-- unrelated RenameIndex/RenameForeignKey statements, cosmetic drift left by
-- the squashed baseline that has nothing to do with this change. This file is
-- hand-written to contain only the three real changes, then applied and
-- verified with `prisma migrate deploy` against the same local DB.
--
--  1. PtiChecklistTemplate.contentVersion — the ROLLOUT key. `version` is a
--     per-org sequence and cannot say which CONTENT an org holds. DEFAULT 1
--     backfills every existing row to the generation it actually carries,
--     which is precisely what makes ensureActivePtiTemplate reseed it at
--     contentVersion 2 on the org's next /pti/today.
--  2. PtiInspection.zoneTimings — per-zone dwell telemetry. NEVER a gate and
--     never read by a safety derivation.
--  3. PtiPriorReview — the driver's review of the previous report, covered by
--     the same signature as today's inspection (396.13(c)).
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'pti v2 migration requires a BYPASSRLS migration role' USING ERRCODE = '42501';
  END IF;
END
$preflight$;

ALTER TABLE public."PtiChecklistTemplate"
  ADD COLUMN "contentVersion" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public."PtiInspection"
  ADD COLUMN "zoneTimings" JSONB;

CREATE TABLE public."PtiPriorReview" (
  "id"                TEXT NOT NULL,
  "orgId"             TEXT NOT NULL,
  -- TODAY's inspection — the one whose drawn signature covers this
  -- certification.
  "inspectionId"      TEXT NOT NULL,
  -- The report that was reviewed.
  "priorInspectionId" TEXT NOT NULL,
  "driverId"          TEXT NOT NULL,
  "certifiedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- [{ defectId, disposition }], disposition ∈ Confirmed | StillPresent.
  -- Shape-validated at the zod boundary and again against the prior report's
  -- own defect rows inside the submit transaction (pti-prior-review.ts).
  "dispositions"      JSONB NOT NULL,
  -- COPIED from today's inspection at write time — a snapshot, so a later
  -- re-sign can never silently restate what this certification was signed
  -- with. Server-minted by the route, never a client-supplied pointer.
  "signatureKey"      TEXT,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PtiPriorReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PtiPriorReview_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- COMPOSITE, same-tenant FKs exactly like PtiItemResult/PtiDefect:
  -- PostgreSQL FK checks BYPASS RLS, so a single-column inspectionId could
  -- otherwise be satisfied by another tenant's row.
  CONSTRAINT "PtiPriorReview_orgId_inspectionId_fkey"
    FOREIGN KEY ("orgId", "inspectionId") REFERENCES public."PtiInspection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- RESTRICT, not CASCADE: the reviewed report is EVIDENCE. It must not
  -- vanish out from under a certification that cites it.
  CONSTRAINT "PtiPriorReview_orgId_priorInspectionId_fkey"
    FOREIGN KEY ("orgId", "priorInspectionId") REFERENCES public."PtiInspection"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PtiPriorReview_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  -- A report cannot review itself.
  CONSTRAINT "PtiPriorReview_distinct_check"
    CHECK ("inspectionId" <> "priorInspectionId"),
  -- dispositions is a LIST, never an object or a bare scalar. Cheap structural
  -- floor under the zod boundary (C-5's "throw on garbage" applied to JSONB).
  CONSTRAINT "PtiPriorReview_dispositions_check"
    CHECK (jsonb_typeof("dispositions") = 'array')
);

-- One review per inspection. A replayed offline submit must not append a
-- second certification to the same report.
CREATE UNIQUE INDEX "PtiPriorReview_orgId_inspectionId_key"
  ON public."PtiPriorReview"("orgId", "inspectionId");
CREATE INDEX "PtiPriorReview_orgId_priorInspectionId_idx"
  ON public."PtiPriorReview"("orgId", "priorInspectionId");
CREATE INDEX "PtiPriorReview_orgId_driverId_certifiedAt_idx"
  ON public."PtiPriorReview"("orgId", "driverId", "certifiedAt");

-- RLS on every tenant table (rls-coverage.test.ts enforces). No explicit GRANT
-- needed — ALTER DEFAULT PRIVILEGES already covers rls_app on new
-- owner-created tables (20260806010000_pti_dvir_foundation precedent).
ALTER TABLE public."PtiPriorReview" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiPriorReview" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiPriorReview"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
