# Launch closeout — 2026-09-26

Owner requested closing every actionable launch item while retaining the free
scheduler/hosting architecture and avoiding a paid GitHub plan.

## Google Gmail verification

Submitted the reviewed Gmail `gmail.modify` request with the approved demo
https://youtu.be/n1BEbkgeI6s and scope justification. Google Cloud verification
centre explicitly reports **"Your app's data access is under review."** Branding
remains verified. The owner separately approved the final questionnaire answers
and CASA acknowledgment after asking what CASA means. No assessor was engaged,
no paid plan was enabled, and no spending was approved.

Google review and the subsequent required restricted-scope security assessment
remain external dependencies. Google charges no assessment fee itself; assessor
pricing is separate and must not be treated as covered by the free hosting plan.
References: https://support.google.com/cloud/answer/13465431 and
https://support.google.com/cloud/answer/13463817.

## Mobile verification

Installed the worktree's locked mobile dependencies and passed the complete
local gate: typecheck, lint, LOC, **4,051 Vitest tests and 194 release-script
checks**. iOS and Android production JavaScript bundles both generated. No mobile
source, release identifier, signing setting, or store metadata changed.

EAS readback:
- iOS build `9f29d336-df3d-4e2d-a9a2-1d5e917eb2d9`, version 1.0.0,
  build `2609.09.10`, FINISHED, production/STORE.
- Android build `656b2f6c-ed19-4b51-9aad-cd65b5a7abce`, version 1.0.0,
  versionCode `12`, FINISHED, preview/INTERNAL.
- Both reference `69f15fa32b666cd5f2a23fe58b4257e0c0e8cf21`; comparing that
  commit with the current mobile source yields no changes.

EAS completion is not proof of Apple processing, TestFlight group membership,
or public store availability. App Store Connect requires owner sign-in for fresh
readback. A simulator is booted; the known physical iPhone is unavailable. Real
camera/push/offline device acceptance and public store release remain unverified.

## Push receipt monitoring

See the 2026-09-26 defect-log entry for the measured acquisition refusal and
bounded retry. The production event's original cause was not logged; do not
claim that the local reproduction proves its exact cause. Real PostgreSQL
recovery ran two attempts and one callback in 811 ms. Persistent failures retain
their original error, and absolute deadlines remain enforced.

## Scheduler observation still due

The first configured daily retention run is September 27 at 04:00 UTC. The owner
approved its recurring schedule, but an extra manual permanent purge was not
requested. Do not run one merely to create a green history row. Scheduled billing
and notifications, plus Gmail renewal, QBO and inbox-signals checks already passed
as recorded in the free-plan cron handoff. QBO explicitly skips when unconfigured.
The next natural full daily cycle is still needed to verify all daily tasks.

## Evidence

Local evidence is in `/Users/usaid/Developer/Haulspan-Gmail-Verification-Video/`:
`google-submission-result.txt`, `launch-mobile-builds.json`,
`launch-closeout-mobile-gate.log`, `launch-mobile-ios-bundle.log`,
`launch-mobile-android-bundle.log`, and `launch-closeout-*` web checks.

## Release validation

The changed web tree passed 10,531 tests (946 environment/integration skips),
TypeScript, lint (24 existing warnings, zero errors), LOC, and the production
webpack build. The built-in Codex review found no actionable regressions after
55 focused tests and TypeScript/ESLint checks. GitHub's hosted jobs still fail
before executing steps because of the existing billing/spending hold; they are
not green. The owner-approved local-gates/direct-deploy exception still applies.
