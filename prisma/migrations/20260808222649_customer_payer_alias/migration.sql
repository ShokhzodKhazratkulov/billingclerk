-- Recall fix F3: payer-name aliases become DATA.
--
-- WHY. A measured recall audit found 22 real payments ($10,285 over 36 days) refused
-- because the payer NAME on the remittance differs from the customer name in the book
-- ("TR EXPRESS INC" pays "Auto Express TR Express"). The knowledge that closes that gap
-- lived in a hand-curated CODE array (recon-agent/normalize.ts PAYER_FAMILIES), which
-- D-2026-0711-1 already proved fragile: the array keys on the normalized form of a
-- customer's NAME, so a rename silently unhooked the alias. This table pins the alias to
-- customerId, so it survives every later rename, and it can be LEARNED (one operator
-- click on an ambiguous card) instead of shipped in a release.
--
-- Additive only. No backfill in SQL: the seed of the existing PAYER_FAMILIES entries is a
-- separate idempotent script (scripts/seed-payer-aliases.ts) because it must RESOLVE
-- names to customer ids per org and SKIP — never guess — anything that resolves to zero
-- or 2+ customers. That resolution is a judgment this migration must not fabricate.
--
-- ***** DEPLOY ORDER IS PART OF THIS MIGRATION *****
-- This table SUPERSEDES the code-side PAYER_FAMILIES expansion, which the same PR DELETED
-- from the matcher. An empty table therefore means NO aliases at all: until the seed runs,
-- all eight families stop resolving (Syngin alone accounted for ~250 remittance lines in the
-- 2026-08-03 audit), which re-creates D-2026-0711-1's payer-unresolved wave and the
-- stale-card 409s behind it. So:
--
--   1. prisma migrate deploy                       (this migration)
--   2. npm run seed:payer-aliases                  (DRY RUN — read the per-org plan)
--   3. npm run seed:payer-aliases -- --write       (record created/exists/skipped PER ORG;
--                                                   every skipped family prints its reason)
--   4. promote the build that contains the matcher change
--
-- Vercel enforces that sequence inside scripts/migrate-deploy.mjs: migration,
-- dry-run, and write all finish (or fail the build) before promotion.
--
-- Step 3 is IDEMPOTENT (proven: a second --write run reports created=0 / exists=N, and
-- src/lib/recon-agent/seed-payer-aliases.test.ts pins it), so running it again after the
-- promote — or on a tenant created later — is safe and is the recovery if the order slips.
-- See docs/PAYER_ALIAS_DEPLOY.md.
--
-- Rebased after 20260806041831_load_geocoded_coordinates. The original branch
-- timestamp collided with 20260806010000_pti_dvir_foundation, so the migration
-- keeps a unique, monotonic deploy order on current main.
BEGIN;

-- One learned payer-name → Customer mapping for one tenant.
CREATE TABLE public."CustomerPayerAlias" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  -- normalizePayerName() OUTPUT for the payer string ("TR EXPRESS INC" → TREXPRESS):
  -- uppercase, legal-suffix and punctuation stripped. The SAME transform the matcher
  -- applies to PaymentEvidence."payerLabel", so a lookup is one exact hit, never fuzzy.
  "normalizedKey" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  -- NULL for a 'seed' row (no human typed it); the accepting operator for 'human'.
  -- Immutable actor snapshot, deliberately not a membership FK — same rationale as
  -- ArSendAuthorization."authorizedByUserId": removing a member must not erase who
  -- taught the alias.
  "createdByUserId" TEXT,
  "source" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerPayerAlias_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerPayerAlias_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Composite (orgId, customerId): an alias can never point at another tenant's
  -- customer. CASCADE — an alias for a deleted customer is meaningless, and it is
  -- derivable knowledge rather than the record of a customer-facing side effect.
  CONSTRAINT "CustomerPayerAlias_org_customer_fkey"
    FOREIGN KEY ("orgId", "customerId") REFERENCES public."Customer"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  -- Provenance is a closed set. 'seed' = translated from the code-side PAYER_FAMILIES
  -- constant; 'human' = an operator accepted a payer suggestion on a recon card.
  CONSTRAINT "CustomerPayerAlias_source_check"
    CHECK ("source" IN ('seed', 'human'))
);

-- ONE STORED customer per payer key per org, and the seed/learn idempotency target. Runtime
-- adds the temporal half of the ambiguity rule: a `seed` row is ignored if later Customer
-- names make its family resolve to a different or second customer; an explicit human link may
-- atomically replace that dormant seed row.
CREATE UNIQUE INDEX "CustomerPayerAlias_org_key_key"
  ON public."CustomerPayerAlias"("orgId", "normalizedKey");

-- "Which payer names does this customer answer to" — the settings/audit read.
CREATE INDEX "CustomerPayerAlias_org_customer_idx"
  ON public."CustomerPayerAlias"("orgId", "customerId");

-- FORCE + tenant_isolation, house shape (rls-coverage asserts FORCE and policy presence;
-- rls-behavior asserts the policy actually denies cross-tenant work). No explicit GRANT
-- here: the runtime role's table privileges are granted outside migrations, and an
-- explicit GRANT would break `prisma migrate dev`'s shadow database, which has no
-- rls_app role. Tenant-owned and NOT bootstrap-exempt — an alias is only ever read
-- inside a withOrg transaction, long after the org is known.
ALTER TABLE public."CustomerPayerAlias" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."CustomerPayerAlias" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."CustomerPayerAlias"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
