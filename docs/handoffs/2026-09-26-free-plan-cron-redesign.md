# Free-plan cron redesign — 2026-09-26

Continues `2026-09-26-session-recovery-cron.md` in the same worktree and PR #497.
The owner explicitly chose a code redesign within free plan limits and said to
avoid a GitHub plan upgrade and proceed. Local release gates and a direct Vercel
production deployment are the approved path while Actions cannot start due to
the account payment/spending-limit hold. This is an owner exception, not green CI.

## Design and operating contract

- Keep cron-job.org as the sole scheduler, with the existing 30-second timeout
  and ten-minute tick cadence. No subscription, Vercel Cron or extra service.
- Persist one aggregate dispatch receipt in the existing AppConfig table before
  acknowledging HTTP 202. No schema migration or tenant data in that record.
- Next `after()` / Vercel `waitUntil` runs the existing Inbox driver after the
  response within its existing 300-second invocation limit. Admission time counts
  against the 240-second work budget, retaining settlement headroom.
- A transaction advisory lock serializes admission and claim. Exactly one worker
  owns a receipt; completion is fenced by run ID and a live lease. Tenant engines
  keep their existing GraphSchedule leases and AgentRun receipts under RLS.
- The next scheduled call recovers a lost callback or expired invocation. A
  preceding failure remains in the durable receipt and returns HTTP 503 while
  recovery runs; only a successful completed worker clears it. This is recovery,
  not a guarantee that external services can never fail.
- Sentry checks actual worker completion every ten minutes. Engine errors,
  incomplete tenant work, budget exhaustion and unsettled receipts remain errors.
  HTTP 202 alone is not completion evidence.

## Validation before deployment

Full unit suite: 10,520 passed / 946 intentionally skipped. Separate PostgreSQL 18
dispatch integration suite: six passed on a fresh, disposable local database using
the non-superuser NOBYPASSRLS role. It covers concurrent admission/claim, abandoned
callbacks, expired workers, stale completion fencing, sticky failures, cadence
deduplication and corrupt-state refusal. Cleanup requires the explicit local DB.

TypeScript, ESLint, LOC ceiling and production webpack build pass. Dependency audit
reports zero vulnerabilities. Built-in review found two issues, both fixed: await
a bounded Sentry flush after the worker and wire the database suite into CI. A
reproduction using the installed SDK and delayed transport confirms both start
and terminal events delivered with zero pending sends when the worker resolves.
The new database step explicitly runs under the non-bypass role. The repository's
existing lint warnings remain; there are no errors. Evidence is recorded locally.
The source upload manifest contains no local environment secrets or video files.

The earlier historical handoff is intentionally left unchanged.

## Production release and observations

Commit `f077a5c7` was pushed to PR #497 and deployed directly to the existing
`clarityclaimai/billing-clerk` project using production environment settings, with
domains held until READY. Build logs confirm no pending migrations and successful
runtime RLS-role checks. Deployment `dpl_Foq8ePKTu29aGiwtabrLo1e4aRmP` was promoted;
`www.haulspan.app` resolves to it. The compatibility cron domain executes it too.

The cron-job.org test at 14:24 UTC returned HTTP 202 in **2.41 seconds**. Run
`87da311d-4d22-4327-a931-5cc192b12921` was observed running, then completed with
`failure:null`; the receipt spans 18.392 seconds. The matching Vercel completion
log reports `status:ok`, 32 organizations, zero org/deadline/engine/budget/settlement/
hook errors and a 17.464-second worker duration. No engines were due in this manual
pass; tenant hooks ran. Subsequent process-jobs runs returned HTTP 200 with zero
reported failures. An unauthenticated tick request correctly returned HTTP 401.

The first **automatic** post-release tick (14:30 UTC schedule, executed 14:30:41)
is Successful / HTTP 202 in **621 ms** in cron-job.org. Receipt
`9b2af254-0431-47b9-826b-fe768d239719` completed with no failure; its matching
monitor is `ok` after 19.543 seconds across all 32 orgs, with zero errors or missed
work and no due engines. The simultaneous storage-intents schedule is Successful /
HTTP 200 in **3.17 seconds**; application summary examined 32 orgs with zero failures
and no reached deadline. The 14:31 minute worker is Successful in 5.12 seconds.
Historical failures were retained and failure notifications remain enabled.

Daily Gmail, inbox-signals and QBO test results from the earlier handoff remain
their execution evidence until the first natural daily runs. Retention's first
run is still due September 27 at 04:00 UTC; no immediate purge was triggered.

The PR remains open; GitHub Actions is still billing-blocked. The direct deployment
does not advance `main` or the release branch. Preserve this commit in the next
release so a later branch deployment does not replace the fix with older source.

Signed-in production Chrome retest: Evidence's exceptions/backlog exclude the
resolved CarMax records and retain two newer open items. Decisions activity shows
System alert tags and generic Gmail details without private mailbox addresses.
Released TRIP-000008's appointment advice refers to improving timing estimates,
not an already-completed release step. No same-origin application console errors
were observed. This retest was read-only; no decisions or trip states were changed.

## Unrelated recovered work

The approved self-test email and Unlisted demo upload are complete. Google's exact
video-link sharing/submission approval and the optional immediate retention purge
test remain pending. Preserve the unsaved Google form and JKX Resend shutdown.

Local evidence: `/Users/usaid/Developer/Haulspan-Gmail-Verification-Video/`.
