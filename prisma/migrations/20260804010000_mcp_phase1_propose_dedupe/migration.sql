-- MCP Phase 1 (N6) — the propose_action idempotency substrate.
--
-- propose_action is the first MCP WRITE. An MCP tool call is retried by the model's
-- transport whenever the response is lost (stream drop, timeout, client reconnect), so
-- without a server-side identity for "this exact proposal", one owner intent silently
-- becomes two Proposed cards in the Agent Inbox.
--
-- THE KEY IS SERVER-DERIVED, NEVER CLIENT-SUPPLIED (src/lib/mcp/propose-key.ts):
--   dedupeKey = 'v1:' || sha256_hex(JSON.stringify([
--     'v1', orgId, agent, actionType, entityType, entityId, canonicalJson(zodParsedPayload)
--   ]))
-- An MCP request id is not stable across a model retry, so it cannot be the key; and an
-- attacker-influenced key would turn a write tool into a READ primitive — a P2002 on a
-- guessed key is an existence oracle for another proposal in the org. `reasoning` is
-- excluded from the hash on purpose: it is model prose, and a model retrying after a lost
-- response reproduces structured arguments reliably and prose unreliably, so hashing it
-- would make almost every real retry miss.
--
-- WHY THE PREDICATE INCLUDES status = 'Proposed' (an INVERTED C-1 lens, deliberate).
-- The two partial uniques already on this table exclude terminal rows so decided history
-- cannot block a fresh card. The same shape is needed here for a sharper reason: a
-- PERMANENT per-call key would let a proposal DISMISSED WEEKS AGO silently swallow a
-- legitimate re-proposal of the same action — the owner would believe he filed something
-- he did not. Scoped to OPEN rows a retry is still idempotent (the retry lands while the
-- original is still Proposed), and a genuine later re-proposal is free. Precedent for
-- excluding a terminal state from a unique: 20260705000000_settlement_partial_unique_void.
--
-- WHY THE PREDICATE INCLUDES dedupeKey IS NOT NULL. The three shipped agents
-- (ar-collections, money-verify, reconciliation) never write this column, so their rows
-- must sit WHOLLY OUTSIDE the index rather than merely tolerate it.
--
-- WHY NOT "NULLS NOT DISTINCT" (the PaymentEvidence_identity_unique idiom,
-- 20260711230000). That modifier makes NULL = NULL for uniqueness, which would collapse
-- every legacy NULL row of an agent in an org into ONE index slot: the SECOND Proposed
-- insert by ANY existing agent would fail P2002 and the AR/verify/recon crons would break.
-- Measured on PostgreSQL 16. Never add it to this index.
--
-- WHY orgId LEADS THE KEY, AND MUST NEVER BE REMOVED. A unique index is enforced by the
-- storage engine BELOW the RLS floor, so a tenant-less key both serializes unrelated
-- tenants against each other and turns a collision into a cross-tenant existence oracle.
--
-- WHY `agent` IS AN INDEX COLUMN, NOT A PREDICATE LITERAL — unlike
-- AgentAction_verify_open_unique / AgentAction_recon_open_unique above, which pin
-- agent = '<name>'. Here the column carries the namespace, so a future agent that adopts a
-- server-derived key gets its own key space with no migration.
--
-- NO RLS BLOCK. AgentAction already has FORCE ROW LEVEL SECURITY + a tenant_isolation
-- policy (0_init); adding a column changes no policy coverage and rls-coverage.test.ts
-- stays green without an exemption.
--
-- LOCKING. ADD COLUMN of a nullable TEXT with no default is catalog-only in PostgreSQL 11+
-- (no table rewrite). The index is deliberately NOT created CONCURRENTLY: CONCURRENTLY
-- cannot run inside a transaction block, and this migration must be atomic. It takes a
-- brief SHARE lock on a 505-row table.
--
-- SAFETY. The column is introduced by this same migration, so every pre-existing row is
-- NULL and outside the partial predicate — a collision is impossible by construction
-- (live prod at time of writing: 505 AgentAction rows; 85 Proposed). Post-deploy check,
-- which must return zero rows:
--   SELECT "orgId","agent","dedupeKey", count(*) FROM "AgentAction"
--    WHERE "dedupeKey" IS NOT NULL AND "status" = 'Proposed'
--    GROUP BY 1,2,3 HAVING count(*) > 1;
--
-- Prisma does not wrap a migration file in a transaction, so BEGIN/COMMIT are explicit
-- (Phase 0 precedent: 20260802235000_mcp_phase0_foundation).

BEGIN;

ALTER TABLE "AgentAction" ADD COLUMN "dedupeKey" TEXT;

CREATE UNIQUE INDEX "AgentAction_open_dedupe_unique"
  ON "AgentAction"("orgId", "agent", "dedupeKey")
  WHERE "dedupeKey" IS NOT NULL AND "status" = 'Proposed';

COMMIT;
