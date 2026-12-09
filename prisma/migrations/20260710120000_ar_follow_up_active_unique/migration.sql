-- One ACTIVE ArFollowUp per broker — DB backstop (adversarial FIX 2, R3).
--
-- App-layer approveReplyAction releases the prior active follow-up before creating
-- a new one, but under READ COMMITTED two CONCURRENT approvals (web + Telegram)
-- both pass the release (neither sees the other's uncommitted insert) and commit
-- TWO active rows — run.ts's per-broker pause map then goes nondeterministic.
--
-- Fix: a PARTIAL unique index over (orgId, customerId) among status='active' rows
-- only. Prisma's @@unique cannot express the WHERE clause, so this is hand-written
-- (settlement-void precedent: 20260705000000_settlement_partial_unique_void).
-- status is NOT NULL (@default("active")), so the predicate has no NULL-leak.
-- Released/lapsed history rows are unconstrained — a broker accumulates any number
-- of them; only the IN-FORCE pause is unique. The app retries ONCE on a violation
-- (re-release now sees the committed winner) and surfaces a clean conflict on a
-- second loss (see src/lib/ar-agent/reply-approve.ts writePause).
--
-- SAFETY: ArFollowUp shipped with R3 in this same PR series — no pre-existing rows
-- can collide (verify anyway before deploy):
--   SELECT "orgId","customerId", count(*) FROM "ArFollowUp"
--    WHERE "status" = 'active' GROUP BY 1,2 HAVING count(*) > 1;

CREATE UNIQUE INDEX "ArFollowUp_org_customer_active_key"
  ON "ArFollowUp"("orgId", "customerId")
  WHERE "status" = 'active';
