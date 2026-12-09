-- MCP write-capability consent substrate (plan §14 rule 13 / Phase 6 prerequisite).
--
-- Every McpGrant issued to date was consented against a screen that promised
-- the opposite of a write tool: src/components/mcp/consent-form.tsx rendered
-- "Read-only access… This connector cannot change BillingClerk data", and
-- src/lib/mcp/consent.ts pinned the OAuth `scope` to a fixed one-element tuple.
-- Adding a write MCP tool without a new, separately-consented capability would
-- therefore silently upgrade credentials the owner approved as read-only.
--
-- THIS MIGRATION IS ADDITIVE ONLY. It adds one nullable-free array column with
-- a default, and widens one existing trigger's guard list — it does not touch
-- `McpGrant_live_unique` (0_squashed_baseline), does not backfill write for
-- any existing row, and does not add a write tool.
--
-- WHY DEFAULT ARRAY['read'] AND NOT A NULLABLE COLUMN. Every pre-existing row
-- must resolve to exactly the promise it was consented under, with no
-- application-layer "treat NULL as read-only" fallback to forget. ADD COLUMN
-- with a non-volatile default is a fast, catalog-only operation on PostgreSQL
-- 11+ (no table rewrite, no lock beyond the brief ACCESS EXCLUSIVE needed to
-- update the catalog) — this table holds low hundreds of rows in prod, so even
-- the pre-11 rewrite cost would be negligible, but the important property is
-- correctness, not speed: there is no window where a row can be read back
-- with an unset/ambiguous capability.
--
-- WHY A TEXT[] AND NOT A BOOLEAN "hasWrite" COLUMN OR AN ENUM. The repo's
-- existing array idiom (String[] @default([]), e.g. GmailIntakePreference.
-- intakeLabelIds, ArFollowUp.toAddresses/ccAddresses) is exactly this shape:
-- a small, order-insensitive set of string tags read with `.includes(...)`.
-- A capability set widens without a migration (a future "delete" or "admin"
-- capability is an application-layer addition, not a schema change), and
-- src/lib/mcp/capabilities.ts is the single place that enumerates the valid
-- values today ("read", "write") — the column itself stays permissive so a
-- schema change is never required to add the next one.
--
-- WHY CAPABILITIES BECOMES IMMUTABLE VIA THE EXISTING IDENTITY TRIGGER, NOT
-- MERELY "no code path updates it". `enforce_mcp_grant_identity_immutable`
-- (20260802235000_mcp_phase0_foundation) already rejects any UPDATE that
-- changes userId/clientId/orgId on a live or revoked row — the exact
-- guarantee "a grant's identity, once written, never changes" this table was
-- built around. Rule 13 requires the same permanence for capabilities: "grants
-- minted under the read-only promise are read-only permanently... never an
-- in-place backfill of the new column." Relying on application code alone to
-- never call `mcpGrant.update({ data: { capabilities } })` is exactly the
-- class of guarantee this repo does not trust to code discipline when a
-- database CHECK/trigger can make the violation impossible instead (see the
-- same reasoning already written into this table's trigger). A grant that
-- needs a broader capability set therefore gets a NEW row: acceptMcpConsent
-- revokes the old row (a normal, already-supported lifecycle transition —
-- only `revokedAt`/`lastUsedAt` were ever mutable) and creates a fresh grant
-- carrying the wider `capabilities` value the user just consented to.
--
-- NO RLS BLOCK. McpGrant is deliberately NOT RLS-governed (see its CREATE
-- TABLE comment in 20260802235000_mcp_phase0_foundation) — it is the bootstrap
-- identity map read before withOrg can set the RLS GUC. Adding a column
-- changes no policy coverage and rls-coverage.test.ts's BOOTSTRAP_EXEMPT
-- entry for this table stays correct unmodified.
--
-- SAFETY. Every pre-existing row gets `capabilities = ARRAY['read']` from the
-- column default in the same statement that adds it — there is no
-- intermediate state where a row lacks a value. Post-deploy check, which must
-- return zero rows (no row may hold "write" until a live consent explicitly
-- requests it, and this migration requests nothing):
--   SELECT "id" FROM "McpGrant" WHERE 'write' = ANY("capabilities");
--
-- Prisma does not wrap a migration file in a transaction, so BEGIN/COMMIT are
-- explicit (precedent: 20260802235000_mcp_phase0_foundation).

BEGIN;

ALTER TABLE "McpGrant"
  ADD COLUMN "capabilities" TEXT[] NOT NULL DEFAULT ARRAY['read']::TEXT[];

CREATE OR REPLACE FUNCTION public.enforce_mcp_grant_identity_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW."userId" IS DISTINCT FROM OLD."userId"
    OR NEW."clientId" IS DISTINCT FROM OLD."clientId"
    OR NEW."orgId" IS DISTINCT FROM OLD."orgId"
    OR NEW."capabilities" IS DISTINCT FROM OLD."capabilities" THEN
    RAISE EXCEPTION 'MCP grant identity is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

COMMIT;
