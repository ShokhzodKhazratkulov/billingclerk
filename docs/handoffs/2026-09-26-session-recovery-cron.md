# Session recovery and cron repair — 2026-09-26

Work resumed in the owner's replacement Codex conversation. The original task
`01a0d953-1f3e-74f0-88af-df2b5d0ea6ff` is idle/interrupted; do not resume it
concurrently. Use worktree `BillingClerk-wt/launch-acceptance-0925`, branch
`codex/tms-qa-followup-20260925`, PR #497. Preserve the original checkout's
unrelated changes.

## Live scheduler state

cron-job.org is authenticated. Nine enabled jobs are present; no legacy direct
recon-agent/verify-agent triggers appeared in the complete inventory. All five
new daily jobs were explicitly approved, including billing delivery and permanent
retention cleanup. They use the existing Authorization key, UTC and canonical
`https://www.haulspan.app` URLs. Responses are not retained by the schedules.

| Job | ID | UTC cadence | Observed result |
| --- | --- | --- | --- |
| process-jobs | 7942488 | Every minute | Latest 50 executions successful |
| storage-intents | 8356545 | Every 15 minutes | One HTTP 500 among 50; subsequent runs successful; code repair awaits deployment |
| tick | 8063889 | Every 10 minutes | Four 30-second timeouts among 50; application completed matching 11:20 UTC request in 40.381 seconds with no failures |
| notifications | 8402934 | 08:30 daily | Corrected redirect and incomplete Authorization; test and next scheduled run HTTP 200 |
| billing | 8512869 | 08:00 daily | First scheduled execution HTTP 200, 14.58 seconds |
| retention | 8515378 | 04:00 daily | Enabled, URL/cadence/credential verified; first run due September 27; immediate destructive test awaits owner reply |
| gmail-watch-renewal | 8515386 | 05:00 daily | Clean retest HTTP 200, 1.59 seconds, zero connection failures after fixture correction |
| sync-qbo | 8515390 | 06:00 daily | HTTP 200, 2.03 seconds; explicitly skipped because QBO is not configured |
| inbox-signals | 8515393 | 07:30 daily | HTTP 200, 7.41 seconds; 32 orgs, zero org/closure/snooze errors |

The three original worker/storage/tick URLs remain on the working
`billing-clerk.vercel.app` compatibility domain. Do not change working technical
identifiers as a branding sweep.

This account's free-plan editor caps timeout at 30 seconds. Its Settings membership
dialog offers 5 minutes for Sustaining Members, including a EUR 12/year choice.
The owner has been asked to activate that plan, or choose a free-plan application
redesign. No purchase, subscription, timeout bypass, early-success response or
monitoring suppression was performed. Tick remains unresolved pending that choice.

## Measured defects and repairs

- Storage 07:15 UTC: Vercel recorded transaction-start failure after 0.749 seconds.
  The patch retries only pre-callback acquisition failure, no more than twice,
  within the original 3-second database operation budget. Started callbacks are
  never replayed; persistent failures still propagate.
- Gmail: four August 19 R2 fixtures had `jkx.test` addresses, NULL access/refresh
  credentials and status Active. Exactly those four were changed to ReauthRequired
  with `oauth_refresh_token_missing`, guarded by exact IDs, status, both null token
  fields, test domain and R2 organization name. Records and token fields were
  preserved. The real Trip Pilot mailbox remains Active and passed catch-up.
- The Gmail client patch persists reconnect-required when a refresh grant is
  missing, using tenant/connection/token-version/status/null-grant compare-and-swap.
  It does not invalidate a still-usable cached access token.
- Defect-log entries: D-2026-0926-CRON-1 through CRON-3.

## Validation and deployment gate

After both patches: TypeScript, full ESLint and LOC pass; full no-database Vitest
has 10,498 passed / 940 skipped. Production webpack build passes with local-only
placeholder environment values. Default Turbopack build cannot bind its local
loader port in this environment. Built-in Codex review found no actionable
regressions; its 382 targeted tests passed. The reviewer hit a heap limit during
its own typecheck, but the coordinator's complete typecheck passed.

No production code was deployed. GitHub Actions still has an account payment /
spending-limit hold; verify/mobile/e2e fail before starting steps. Repository
standards prohibit merge and production promotion until those gates pass. The
storage retry and preventative Gmail code therefore remain pending release.

## Gmail verification recovery

The owner-approved exact self-addressed synthetic test email was sent, received
and read once. The reviewed demo was extended from 2:20 to 2:34 to include that
evidence, rendered, decoded and uploaded to the approved Exadot LLC YouTube channel
as Unlisted. The generated title was retained; no custom description was published.

Google project's data-use and scope-justification fields are prepared but unsaved.
Automatic approval review separately rejected sharing the video URL with Google;
the owner has been asked for explicit permission to add the link and submit the
existing scopes. Do not submit until the reply arrives. No new OAuth scopes are
requested. Gmail branding is verified; restricted-scope review is not yet submitted.

Local evidence and video project:
`/Users/usaid/Developer/Haulspan-Gmail-Verification-Video/`.
Its `recovery-state.md` has the video link and current pending questions.

Preserve the JKX / org_default Resend shutdown; no delivery was re-enabled.
