-- SAF-4a: the claims spine — Claim + ClaimDamageLink + ClaimCost — and the
-- composite tenant key LoadInspection was missing.
--
-- Purely ADDITIVE: three new tenant-owned tables, one new unique index on an
-- existing table (LoadInspection.id is already the PK, so the index is
-- satisfiable on any row set), no existing column changes type/nullability,
-- no DROP of any kind. C-65's expand/contract window therefore does not apply
-- (docs/DEFECT_LOG.md, heading "C-65 · A contract migration ...").
--
-- Production census immediately before this migration (Neon prod, read-only,
-- coordinator, 2026-08-29 21:20 ET): Load = 1686 with "claimCents" <> 0 = 0;
-- InspectionDamage = 5; LoadInspection Completed 2 / Draft 2; Vehicle = 1717
-- (12 superseded); SettlementLine sourceType = 'claim' = 0; DeductionPlan = 0.
-- FND-3 holds literally: ZERO production rows change behaviour on deploy.
--
-- WHY EVERY SUBJECT FK ON Claim IS RESTRICT. A filed claim is a legal artefact
-- that cites a load, a hauled VIN, an inspection, a driver, a unit and (when
-- chargeable) a broker. None of those may be deletable underneath it. In this
-- repo those rows retire by status/tombstone anyway; the one hard-delete path
-- (deleteDraftLegacyLoadTx, src/lib/p6/legacy-sync.ts) counts claims as
-- evidence and refuses BEFORE reaching the FK. Where the FK still fires, the
-- SAME PR maps isFkViolation -> 409 on every route that can meet it (measured
-- at f5130bab: only drivers + compliance routes had the mapping): loads DELETE,
-- orders/[id]/vehicles PUT, loads PUT (placeholder truncation), customers
-- DELETE, inspect/damage DELETE (C-28). A route outside that list that meets
-- one of these FKs is a 500 and a DEFECT_LOG instance, not a design property.
--
-- WHY ClaimDamageLink.damage IS RESTRICT AND ClaimDamageLink.claim IS CASCADE.
-- The evidence side is what must not vanish under a filed claim (plan F-6).
-- The claim side is the owner: a link has no existence apart from its claim,
-- and claims are never hard-deleted (void only; no DELETE route exists).
-- InspectionDamage.inspection is ON DELETE CASCADE (prisma/schema.prisma:815)
-- and no product code deletes a LoadInspection row; the paths that CAN delete
-- a mark are pre-signature only (DELETE /api/inspect/damage, the sign-time
-- reconcile) and linkDamages() refuses any mark on an unsigned phase, so
-- Restrict here is the backstop, not the front door.
--
-- WHY ClaimCost HAS A direction COLUMN AND category IS NOT A SIGN. The
-- settlement-kinds.ts lesson ($4,816 swing): a label that doubles as a sign
-- discriminator inverts silently when a member is added. direction is
-- declared once in src/lib/claims/claim-kinds.ts as two explicit sets and
-- ClaimCost_direction_check mirrors it; claim-kinds-lockstep.test.ts parses
-- THIS FILE and asserts set equality for status, claimType, category, phase
-- and direction (C-24).
--
-- WHY approvedAmountCents IS NULLABLE AND CHECKED AGAINST status. null = not
-- adjudicated, never 0 (C-5). Claim_adjudication_check makes the DB hold that
-- meaning: Open/Submitted rows MUST be null; Approved/Denied/Closed rows MUST
-- be non-null (a denial is an adjudication at 0). Voided rows keep whatever
-- they had at void.
--
-- ROLLBACK: before any row exists, DROP the three tables and the
-- LoadInspection unique index after reverting readers. Once rows exist,
-- export first — claims are the retention artefact for a cargo dispute.
BEGIN;

-- BYPASSRLS preflight (house pattern, 20260829160000/migration.sql:88-104).
-- No data step below reads a FORCE-RLS table, so this guards the FUTURE shape
-- of this file (a widening migration adds a data step and inherits it) and
-- fails loudly if MIGRATE_DATABASE_URL is ever miswired to a NOBYPASSRLS role.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'claims spine migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 0. The composite tenant key LoadInspection never had (spec §0.4, §1.3).
--    Prisma's generated name for @@unique([orgId, id]). Must precede the
--    Claim FK that references it.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "LoadInspection_orgId_id_key"
  ON public."LoadInspection"("orgId", "id");

-- ---------------------------------------------------------------------------
-- 1. Claim
-- ---------------------------------------------------------------------------
CREATE TABLE public."Claim" (
  "id"                  TEXT NOT NULL,
  "orgId"               TEXT NOT NULL,
  "claimNumber"         TEXT NOT NULL,
  "claimType"           TEXT NOT NULL,
  "status"              TEXT NOT NULL DEFAULT 'Open',
  "incidentDate"        TIMESTAMP(3),
  "reportedDate"        TIMESTAMP(3) NOT NULL,
  "description"         TEXT,
  "orderId"             TEXT,
  "loadId"              TEXT,
  "vehicleId"           TEXT,
  "inspectionId"        TEXT,
  "driverId"            TEXT,
  "truckId"             TEXT,
  "trailerId"           TEXT,
  "customerId"          TEXT,
  "claimedAmountCents"  INTEGER NOT NULL DEFAULT 0,
  -- NULL = not adjudicated. See the header and Claim_adjudication_check.
  "approvedAmountCents" INTEGER,
  "reserveAmountCents"  INTEGER,
  "deductibleCents"     INTEGER,
  "insurerName"         TEXT,
  "policyNumber"        TEXT,
  "insurerClaimNumber"  TEXT,
  "adjusterName"        TEXT,
  "adjusterPhone"       TEXT,
  "adjusterEmail"       TEXT,
  "submittedAt"         TIMESTAMP(3),
  "adjudicatedAt"       TIMESTAMP(3),
  "closedAt"            TIMESTAMP(3),
  "voidedAt"            TIMESTAMP(3),
  "voidReason"          TEXT,
  "createRequestId"     TEXT,
  "version"             INTEGER NOT NULL DEFAULT 0,
  "recordedByEmail"     TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Claim_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Claim_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Composite tenant FKs, all RESTRICT (header). MATCH SIMPLE: a NULL subject
  -- column satisfies its FK vacuously; shape is policed by Claim_evidence_check
  -- and by the writer, which resolves the chain from the load/inspection rows.
  CONSTRAINT "Claim_orgId_orderId_fkey"
    FOREIGN KEY ("orgId", "orderId") REFERENCES public."Order"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_loadId_fkey"
    FOREIGN KEY ("orgId", "loadId") REFERENCES public."Load"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_vehicleId_fkey"
    FOREIGN KEY ("orgId", "vehicleId") REFERENCES public."Vehicle"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_inspectionId_fkey"
    FOREIGN KEY ("orgId", "inspectionId") REFERENCES public."LoadInspection"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_driverId_fkey"
    FOREIGN KEY ("orgId", "driverId") REFERENCES public."Driver"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_truckId_fkey"
    FOREIGN KEY ("orgId", "truckId") REFERENCES public."Truck"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_trailerId_fkey"
    FOREIGN KEY ("orgId", "trailerId") REFERENCES public."Trailer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Claim_orgId_customerId_fkey"
    FOREIGN KEY ("orgId", "customerId") REFERENCES public."Customer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  -- Closed vocabularies. Mirror src/lib/claims/claim-kinds.ts exactly;
  -- claim-kinds-lockstep.test.ts parses this file. Widen by DROP + re-ADD in a
  -- NEW migration, never by editing this file (C-24).
  CONSTRAINT "Claim_claimType_check"
    CHECK ("claimType" IN ('CargoDamage', 'PhysicalDamage', 'Liability', 'WorkersComp', 'Other')),
  CONSTRAINT "Claim_status_check"
    CHECK ("status" IN ('Open', 'Submitted', 'Approved', 'Denied', 'Closed', 'Voided')),

  -- Money magnitudes. NULL is legal on the three nullable ones and means
  -- "unknown / not adjudicated", never 0.
  CONSTRAINT "Claim_money_check"
    CHECK (
      "claimedAmountCents" >= 0 AND
      ("approvedAmountCents" IS NULL OR "approvedAmountCents" >= 0) AND
      ("reserveAmountCents"  IS NULL OR "reserveAmountCents"  >= 0) AND
      ("deductibleCents"     IS NULL OR "deductibleCents"     >= 0)
    ),

  -- THE adjudication invariant, held by the database (header).
  CONSTRAINT "Claim_adjudication_check"
    CHECK (
      ("status" IN ('Open', 'Submitted')          AND "approvedAmountCents" IS NULL)     OR
      ("status" IN ('Approved', 'Denied', 'Closed') AND "approvedAmountCents" IS NOT NULL) OR
      ("status" = 'Voided')
    ),

  -- The tombstone pair moves with status, both directions.
  CONSTRAINT "Claim_void_check"
    CHECK (
      ("status" = 'Voided'  AND "voidedAt" IS NOT NULL AND "voidReason" IS NOT NULL) OR
      ("status" <> 'Voided' AND "voidedAt" IS NULL)
    ),

  -- An inspection is always cited THROUGH its load.
  CONSTRAINT "Claim_evidence_check"
    CHECK ("inspectionId" IS NULL OR "loadId" IS NOT NULL),

  CONSTRAINT "Claim_text_check"
    CHECK (
      length("claimNumber") BETWEEN 1 AND 40 AND
      length("claimType")   BETWEEN 1 AND 30 AND
      length("status")      BETWEEN 1 AND 20 AND
      ("description"        IS NULL OR length("description")        BETWEEN 1 AND 4000) AND
      ("insurerName"        IS NULL OR length("insurerName")        BETWEEN 1 AND 200)  AND
      ("policyNumber"       IS NULL OR length("policyNumber")       BETWEEN 1 AND 120)  AND
      ("insurerClaimNumber" IS NULL OR length("insurerClaimNumber") BETWEEN 1 AND 120)  AND
      ("adjusterName"       IS NULL OR length("adjusterName")       BETWEEN 1 AND 200)  AND
      ("adjusterPhone"      IS NULL OR length("adjusterPhone")      BETWEEN 1 AND 60)   AND
      ("adjusterEmail"      IS NULL OR length("adjusterEmail")      BETWEEN 1 AND 320)  AND
      ("voidReason"         IS NULL OR length("voidReason")         BETWEEN 1 AND 2000) AND
      ("createRequestId"    IS NULL OR length("createRequestId")    BETWEEN 1 AND 64)   AND
      ("recordedByEmail"    IS NULL OR length("recordedByEmail")    BETWEEN 1 AND 200)
    )
);

-- Composite tenant key for the two child tables (schema:1690-1694 rationale).
CREATE UNIQUE INDEX "Claim_orgId_id_key"
  ON public."Claim"("orgId", "id");

-- C-1 (docs/DEFECT_LOG.md, heading "C-1 · DB-constraint / query semantics ...").
-- PARTIAL, not full: a voided claim must not burn its number forever
-- (Settlement voided-reissue precedent, schema:2672-2676).
CREATE UNIQUE INDEX "Claim_orgId_claimNumber_active_key"
  ON public."Claim"("orgId", "claimNumber")
  WHERE "voidedAt" IS NULL;

-- POST idempotency (invoice.ts contract): a replayed create with the same
-- requestId lands on THIS index and the writer returns the existing row.
CREATE UNIQUE INDEX "Claim_orgId_createRequestId_key"
  ON public."Claim"("orgId", "createRequestId")
  WHERE "createRequestId" IS NOT NULL;

CREATE INDEX "Claim_orgId_claimNumber_idx"  ON public."Claim"("orgId", "claimNumber");
CREATE INDEX "Claim_orgId_status_idx"       ON public."Claim"("orgId", "status");
CREATE INDEX "Claim_orgId_loadId_idx"       ON public."Claim"("orgId", "loadId");
CREATE INDEX "Claim_orgId_vehicleId_idx"    ON public."Claim"("orgId", "vehicleId");
CREATE INDEX "Claim_orgId_inspectionId_idx" ON public."Claim"("orgId", "inspectionId");
CREATE INDEX "Claim_orgId_driverId_idx"     ON public."Claim"("orgId", "driverId");
CREATE INDEX "Claim_orgId_customerId_idx"   ON public."Claim"("orgId", "customerId");
CREATE INDEX "Claim_orgId_createdAt_idx"    ON public."Claim"("orgId", "createdAt");

-- ---------------------------------------------------------------------------
-- 2. ClaimDamageLink — the evidence join
-- ---------------------------------------------------------------------------
CREATE TABLE public."ClaimDamageLink" (
  "id"                   TEXT NOT NULL,
  "orgId"                TEXT NOT NULL,
  "claimId"              TEXT NOT NULL,
  "damageId"             TEXT NOT NULL,
  "vehicleId"            TEXT,
  -- C-30 snapshots, copied from the mark at link time by linkDamages().
  "phase"                TEXT NOT NULL,
  "damageCodeSnapshot"   TEXT NOT NULL,
  "estimateCents"        INTEGER,
  "repairVendor"         TEXT,
  -- SERVER-MINTED into documents/claims/${orgId}/ ; never client-supplied.
  "repairInvoiceFileKey" TEXT,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClaimDamageLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClaimDamageLink_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Owner side: Cascade (header).
  CONSTRAINT "ClaimDamageLink_orgId_claimId_fkey"
    FOREIGN KEY ("orgId", "claimId") REFERENCES public."Claim"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Evidence side: RESTRICT (plan F-6, header).
  CONSTRAINT "ClaimDamageLink_orgId_damageId_fkey"
    FOREIGN KEY ("orgId", "damageId") REFERENCES public."InspectionDamage"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ClaimDamageLink_orgId_vehicleId_fkey"
    FOREIGN KEY ("orgId", "vehicleId") REFERENCES public."Vehicle"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,

  -- Mirrors INSPECTION_PHASES (src/lib/inspection-shared.ts:18) — the same
  -- two values InspectionDamage.phase carries, snapshotted.
  CONSTRAINT "ClaimDamageLink_phase_check"
    CHECK ("phase" IN ('Pickup', 'Delivery')),
  CONSTRAINT "ClaimDamageLink_estimate_check"
    CHECK ("estimateCents" IS NULL OR "estimateCents" >= 0),
  CONSTRAINT "ClaimDamageLink_text_check"
    CHECK (
      length("damageCodeSnapshot") BETWEEN 1 AND 8 AND
      ("repairVendor"         IS NULL OR length("repairVendor")         BETWEEN 1 AND 200) AND
      ("repairInvoiceFileKey" IS NULL OR length("repairInvoiceFileKey") BETWEEN 1 AND 500)
    )
);

CREATE UNIQUE INDEX "ClaimDamageLink_orgId_id_key"
  ON public."ClaimDamageLink"("orgId", "id");
-- FULL unique on purpose: links are deleted (unlinked), never tombstoned, so
-- there is no soft-delete row to exclude (C-1 reasoning does not apply).
CREATE UNIQUE INDEX "ClaimDamageLink_orgId_claimId_damageId_key"
  ON public."ClaimDamageLink"("orgId", "claimId", "damageId");
CREATE INDEX "ClaimDamageLink_orgId_damageId_idx"  ON public."ClaimDamageLink"("orgId", "damageId");
CREATE INDEX "ClaimDamageLink_orgId_vehicleId_idx" ON public."ClaimDamageLink"("orgId", "vehicleId");

-- ---------------------------------------------------------------------------
-- 3. ClaimCost — the directional ledger
-- ---------------------------------------------------------------------------
CREATE TABLE public."ClaimCost" (
  "id"              TEXT NOT NULL,
  "orgId"           TEXT NOT NULL,
  "claimId"         TEXT NOT NULL,
  "category"        TEXT NOT NULL,
  -- THE sign discriminator (header). Mirrors CLAIM_COST_DIRECTIONS.
  "direction"       TEXT NOT NULL,
  "amountCents"     INTEGER NOT NULL,
  "description"     TEXT NOT NULL,
  "vendor"          TEXT,
  "incurredOn"      TIMESTAMP(3),
  "voidedAt"        TIMESTAMP(3),
  "voidReason"      TEXT,
  "recordedByEmail" TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClaimCost_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClaimCost_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClaimCost_orgId_claimId_fkey"
    FOREIGN KEY ("orgId", "claimId") REFERENCES public."Claim"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,

  -- Label vocabulary. Mirrors CLAIM_COST_CATEGORIES.
  CONSTRAINT "ClaimCost_category_check"
    CHECK ("category" IN ('Repair', 'Diminution', 'Tow', 'Storage', 'Legal', 'Deductible', 'Other')),
  -- SIGN vocabulary. Mirrors CLAIM_COST_DIRECTIONS (union of the two explicit
  -- membership sets in claim-kinds.ts).
  CONSTRAINT "ClaimCost_direction_check"
    CHECK ("direction" IN ('Cost', 'Recovery')),
  -- Magnitude, never signed.
  CONSTRAINT "ClaimCost_amount_check"
    CHECK ("amountCents" >= 0),
  -- A voided ledger row always says why.
  CONSTRAINT "ClaimCost_void_check"
    CHECK (("voidedAt" IS NULL AND "voidReason" IS NULL) OR ("voidedAt" IS NOT NULL AND "voidReason" IS NOT NULL)),
  CONSTRAINT "ClaimCost_text_check"
    CHECK (
      length("description") BETWEEN 1 AND 500 AND
      ("vendor"          IS NULL OR length("vendor")          BETWEEN 1 AND 200) AND
      ("voidReason"      IS NULL OR length("voidReason")      BETWEEN 1 AND 2000) AND
      ("recordedByEmail" IS NULL OR length("recordedByEmail") BETWEEN 1 AND 200)
    )
);

CREATE UNIQUE INDEX "ClaimCost_orgId_id_key"      ON public."ClaimCost"("orgId", "id");
CREATE INDEX        "ClaimCost_orgId_claimId_idx" ON public."ClaimCost"("orgId", "claimId");

-- ---------------------------------------------------------------------------
-- ENABLE + FORCE + tenant_isolation, house shape, copied verbatim from
-- 20260828140000_compliance_document_spine/migration.sql:279-293. ONE policy
-- with no FOR clause = FOR ALL; rls-coverage.test.ts inventories every
-- orgId-bearing base table and asserts FORCE + this policy name, so these
-- three tables are auto-discovered — no registration anywhere.
-- ---------------------------------------------------------------------------
ALTER TABLE public."Claim" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Claim" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Claim"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."ClaimDamageLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ClaimDamageLink" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ClaimDamageLink"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."ClaimCost" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ClaimCost" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."ClaimCost"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
