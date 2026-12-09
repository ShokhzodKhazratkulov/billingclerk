-- REC-1 — PaymentEvidence identity dedupe, DB backstop.
--
-- intakeEvidence (src/lib/recon-agent/intake.ts) dedupes new rows against already-stored
-- rows on the identity tuple (orgId, normalizedRef, amountCents, evidenceDate) with a
-- read-then-write pre-check (findMany → build existingKeys → create the survivors). Under
-- READ COMMITTED, two CONCURRENT intake calls for the SAME remittance line (the Gmail
-- poller double-fetch: two overlapping cron fires processing the same email, or a manual
-- paste racing the poller) both read existing=[] (neither sees the other's uncommitted
-- insert) and both INSERT — TWO PaymentEvidence rows with DISTINCT cuid ids for the ONE
-- payment line. Because the recon card's entityId is the evidenceId, the two distinct
-- evidence ids then yield two distinct "mark paid" cards that AgentAction_recon_open_unique
-- (keyed on entityId=evidenceId) cannot dedupe — a real double-booking risk once REC-2 acts
-- on both. The payment_evidence migration only added NON-unique indexes, so nothing at the
-- DB level stopped this.
--
-- Fix: a UNIQUE index over the identity tuple. The app-side dedupeKey treats a NULL amount
-- or date as a LITERAL "null" token (two no-amount rows for the same ref DO collide), so
-- the index must match that semantics — hence NULLS NOT DISTINCT (Postgres 15+, which Neon
-- runs), which makes NULL == NULL for uniqueness. Prisma's @@unique cannot express NULLS
-- NOT DISTINCT, so this is hand-written (same precedent as AgentAction_recon_open_unique in
-- 20260711210000). evidenceDate is stored at midnight UTC (T00:00:00.000Z) so uniqueness on
-- the raw timestamp is date-level — matching intake's date-only dedupe key.
--
-- The app catches the resulting P2002 (savepoint-wrapped, per-row) and treats it as an
-- already-stored duplicate → skip, keeping the check-then-act pre-check as the fast path and
-- the index as the atomic backstop.
--
-- SAFETY: the reconciliation agent + this identity dedupe ship together — but existing rows
-- from an earlier deploy of REC-1 could theoretically already contain a duplicate. Verify no
-- pre-existing collision before deploy (would block the CREATE):
--   SELECT "orgId","normalizedRef","amountCents","evidenceDate", count(*)
--     FROM "PaymentEvidence"
--    GROUP BY 1,2,3,4 HAVING count(*) > 1;

CREATE UNIQUE INDEX "PaymentEvidence_identity_unique"
  ON "PaymentEvidence"("orgId", "normalizedRef", "amountCents", "evidenceDate")
  NULLS NOT DISTINCT;
