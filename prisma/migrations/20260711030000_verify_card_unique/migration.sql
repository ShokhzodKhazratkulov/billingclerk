-- One OPEN verify card per (load, checkType) — DB backstop (adversarial F1, D3).
--
-- App-layer proposeCards (src/lib/verify-agent/run.ts) dedupes on an open card's
-- payload fingerprint, but under READ COMMITTED two CONCURRENT runs (the cron GET
-- and a Run-now POST overlapping) both read open=[] (neither sees the other's
-- uncommitted insert) and both create — TWO identical Proposed cards for the same
-- (loadId, checkType), and no later run self-heals them (both match the live
-- fingerprint, so the stale-content expiry keeps both).
--
-- Fix: a PARTIAL unique index over (orgId, entityId, actionType) among OPEN
-- money-verify rows only. Prisma's @@unique cannot express the WHERE clause, so
-- this is hand-written (ArFollowUp precedent: 20260710120000_ar_follow_up_active_
-- unique; settlement-void before it). Scoped by agent='money-verify' so the AR
-- collections agent's rows are completely untouched (its own per-broker dedupe is
-- app-layer by design), and by status='Proposed' so decided/expired history rows
-- are unconstrained — a load can accumulate any number of resolved cards; only the
-- OPEN finding is unique. status and agent are both NOT NULL (status has a schema
-- default, agent is required), so the predicate has no NULL-leak.
-- The app treats a violation as "already carded" and skips (savepoint-wrapped so
-- the surrounding tx survives — see proposeCards).
--
-- SAFETY: the money-verify agent ships in this same PR — no pre-existing rows can
-- collide (verify anyway before deploy):
--   SELECT "orgId","entityId","actionType", count(*) FROM "AgentAction"
--    WHERE "status" = 'Proposed' AND "agent" = 'money-verify'
--    GROUP BY 1,2,3 HAVING count(*) > 1;

CREATE UNIQUE INDEX "AgentAction_verify_open_unique"
  ON "AgentAction"("orgId", "entityId", "actionType")
  WHERE "status" = 'Proposed' AND "agent" = 'money-verify';
