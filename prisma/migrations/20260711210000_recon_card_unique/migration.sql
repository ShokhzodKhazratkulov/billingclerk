-- One OPEN reconciliation card per PaymentEvidence row — DB backstop (REC-1).
--
-- App-layer proposeCards (src/lib/recon-agent/run.ts) dedupes on an open card's
-- payload fingerprint, but under READ COMMITTED two CONCURRENT runs (the recon
-- cron GET and an intake-route sweep overlapping) both read open=[] (neither sees
-- the other's uncommitted insert) and both create — TWO Proposed cards for the same
-- evidence row, and no later run self-heals them (both match the live fingerprint).
--
-- Fix: a PARTIAL unique index over (orgId, entityId, actionType) among OPEN
-- reconciliation rows only. Prisma's @@unique cannot express the WHERE clause, so
-- this is hand-written (verify-agent precedent: 20260711030000_verify_card_unique;
-- ArFollowUp/settlement-void before it). entityId = the PaymentEvidence id,
-- entityType = "PaymentEvidence". Scoped by agent='reconciliation' so the AR
-- collections + money-verify agents' rows are completely untouched, and by
-- status='Proposed' so decided/expired history rows are unconstrained — an evidence
-- row can accumulate any number of resolved cards; only the OPEN one is unique.
-- status and agent are both NOT NULL (status has a schema default, agent is
-- required), so the predicate has no NULL-leak.
-- The app treats a violation as "already carded" and skips (savepoint-wrapped so
-- the surrounding tx survives — see proposeCards).
--
-- SAFETY: the reconciliation agent ships in this same PR — no pre-existing rows can
-- collide (verify anyway before deploy):
--   SELECT "orgId","entityId","actionType", count(*) FROM "AgentAction"
--    WHERE "status" = 'Proposed' AND "agent" = 'reconciliation'
--    GROUP BY 1,2,3 HAVING count(*) > 1;

CREATE UNIQUE INDEX "AgentAction_recon_open_unique"
  ON "AgentAction"("orgId", "entityId", "actionType")
  WHERE "status" = 'Proposed' AND "agent" = 'reconciliation';
