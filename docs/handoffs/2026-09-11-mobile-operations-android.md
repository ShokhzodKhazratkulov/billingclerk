# Mobile daily operations and Android notifications — in progress

Working tree: `/private/tmp/haulspan-driver-workflow-0911`, branch
`fix/mobile-operations-android-0912`, based on `6f1c5a42`.
No commit, PR, deployment, TestFlight submission or new Android release has been
made for this wave. Do not call this wave released or launch ready.
The original checkout and its foreign `docs/DEFECT_LOG.md` edit remain untouched.

## Owner scope and current approval gates

The owner approved implementation and beta distribution for iOS and Android.
Light mode is primary. Scope is routine office operations: create/edit loads,
status changes, documents and reachable assignment/check-in/issue actions, plus
the reported Android notification failure. The capability matrix and remaining
TMS parity scopes are in `docs/mobile/operations-capability-roadmap.md`.

Firebase project creation and Firebase Terms were explicitly approved. Project
`haulspan` now exists on Spark, with Android app `com.haulspan.android`; its public
`google-services.json` is included in the mobile source. Messaging V1 is enabled.
Analytics/Gemini/Developer Program were not enabled. No billing upgrade occurred.

The owner's latest instruction, "Pls release android and ios too", authorized
the dedicated `haulspan-expo-push` sender account/Expo credential upload and the
reviewed atomic workspace-cookie integration. The integration is applied and
reviewed. Do not ask for those approvals again. The intended sender has only
Firebase Cloud Messaging API Admin in `haulspan`, for existing Expo project
`@mytrux/billing-clerk`; do not substitute the broader Firebase Admin account.

Google Cloud Terms reappeared in Chrome tab `127085689`. Automatic approval
review rejected accepting those separate terms; an explicit Terms question is
pending. No agent has accepted Google Cloud Terms, and no sender service account
or private key has been created or uploaded. Firebase Terms approval does not
settle this new Google Cloud Terms gate.

## Implemented source

- Native new/edit load forms, customer search, vehicle entry, driver choice,
  integer-cent money boundaries, BILL/COP/COD instructions, sparse edits and exact
  reference recovery. New forms ask for a scheduled delivery date; the existing
  actual delivery date is explicitly labelled and only shown during editing.
- Office detail actions: edit, document list/open/attach, status confirmation,
  and existing assignment/check-in/issue commands. Server roles remain the
  authority. Accountant permission distinctions are documented in the roadmap.
- Office document GET now requires an office role and a tenant-scoped load before
  listing or signing. The native viewer only accepts HTTPS; local HTTP MinIO
  cannot prove the final signed-URL viewer journey. No custom share/export action.
- Android config guard, channel-before-token flow, accurate enablement state,
  token deadline, actual platform and durable installation sequence. Server
  migration `20260912150000_mobile_device_registration_sequence` adds the sequence
  and rejects stale/duplicate writers under the installation advisory lock.
  Missing-row DELETE retains a disabled tombstone. Legacy writers are admitted
  only until the installation has a sequenced row.
- All runtime-role bootstrap recipes now grant the exact Expo token transfer
  function signature. Existing production permission was confirmed read-only.
- Android long-form keyboard handling measures only remaining window overlap,
  includes the native header offset and checks actual connected native subtree
  ownership before measuring the focused input. iOS automatic insets remain.
- Save navigation waits for the route's removal-prevention context to clear.
  Editor header back-menu configuration stays fixed. Edit dismisses to the
  existing details route; create replaces the form. A confirmed form stays locked
  until navigation removes it.

## Workspace transaction integrated and reviewed

The installed Better Auth SDK encodes both values into memory before a single
synchronous native write/verification/rollback. The unsafe earlier per-chunk
candidate must not be restored. Full-path proofs cover replacement sign-ins,
identical early chunks, failed rollback, malformed jars and failed snapshot reads.
Session continuations prevent A's late recovery from rebinding B's actor or cache.

Final review additionally reproduced an old organization GET persisting after
real QueryClient cancellation and a completed switch. Workspace intent ownership
now begins synchronously before cancellation, retires earlier read continuations,
refuses new reads while pending, and stays held through actor/cache replacement.
Staged old SDK writes also abort before touching native storage (D-2026-0911-32).

The new generation initially hid a local recovery failure during the next retry.
The hook now carries the visible error onto the new intent, or a session-only
error lease during damaged-auth refresh, before its first await. Pending retries
keep the workspace unavailable; another sign-in never inherits the error
(D-2026-0911-33).

Final review also reproduced a refused switch restoring the old actor while
leaving its server notification installation revoked. Confirmed rollback now
rechecks permission and obtains a fresh token without prompting, then restores
registration at a higher durable sequence. Session guards fence every await;
unconfirmed rollback never restores. Mounted Settings observes the same result,
including checking and retry states (D-2026-0911-37).

The independent TypeScript reviewer approved the frozen workspace and notification
changes after 69 focused tests and 27 actual-SDK/app proofs (18 workspace and nine
notification cases), mobile TypeScript and full mobile lint passed. The two
former TS2554 integration errors are resolved; AppProvider is now 599 lines.

Native status QA then found the detail renderer retaining Pending after the API
and PostgreSQL reported InTransit. `getLoad` and `getTrip` now use callbacks tied
to their current arrays, so render reads no longer wait for a passive-effect ref
update. Stable event handlers are unchanged. Three regressions execute the actual
provider selectors before effects; all fail under the old helper. Independent
TypeScript review approved this correction (D-2026-0911-38).

## Verification evidence

- Final CI-equivalent root gate: 11,287 passed / three skipped across 1,254
  files. Root TypeScript, lint, LOC and safe Next production build passed. Logs:
  `/private/tmp/haulspan-ops-root-ci-gate-tests-v2.log` and
  `/private/tmp/haulspan-ops-root-final-build.log`.
- This supersedes the earlier 73-suite failure under the wrong fixture role and
  disabled ACC1 cutover. The final run used isolated `billingclerk_mobile_ops_gate`
  with owner fixture/test URLs, a separate runtime RLS URL, complete CI grants and
  acknowledged ACC1 fork activation. Legitimate bootstrap, PTI fixture and Expo
  plugin-tuple guard fixes found during the gates are recorded as D-2026-0911-34
  through D-2026-0911-36.
- Isolated PostgreSQL 18: all migrations applied, 32 live API checks passed and
  cleaned up; six real database device races passed, including observed lock
  waits and stale token-transfer refusal. Logs:
  `/private/tmp/haulspan-mobile-ops-live-smoke-local-final.log` and
  `/private/tmp/haulspan-mobile-device-db-test-final.log`.
- Final mobile gate v4 after the selector/font corrections: all 4,051 application
  tests and 194 release tests passed; TypeScript, full lint and LOC passed
  (665 files, maximum 600 lines). Both final iOS and Android production JS
  bundles passed using the actual mobile `bundle:ios` and `bundle:android`
  commands. A parent orchestration command exited 1 only after the test gate
  completed because it named a nonexistent bundle alias; no test failed, and
  both correct bundle commands then succeeded. Logs:
  `/private/tmp/haulspan-ops-mobile-final-gate-v4.log`,
  `/private/tmp/haulspan-ops-final-ios-bundle-v4.log` and
  `/private/tmp/haulspan-ops-final-android-bundle-v4.log`.
- Android debug APK built with JDK 17; its resources contain all four required
  Firebase configuration values. The distributed APK 11 lacked all four. The
  local installation reached the native notification permission prompt, accepted
  Allow and showed Dispatch alerts on. A read-only database check confirmed
  platform `android`, sequence 25, status Active and a non-null push token (the
  token was not printed). Actual delivery remains unverified and needs the
  pending Expo sender credential.
- Native API 36 emulator: created `UI-QA-0912-1`, saved an edit, attached a real
  611-byte synthetic PDF through Android's system picker and confirmed its
  filename/size/evidence kind in PostgreSQL. Initial create and edit saves exposed
  a native detached-header error. The corrected edit returned to details, and a
  second full creation `UI-QA-0912-2` at 1.5 font scale opened details without the
  error and displayed Sep 13 as scheduled delivery. Warning count stayed at 62
  throughout the post-ownership-fix creation (no new measurement warnings).
  The office status sheet also changed the first QA load to InTransit, confirmed
  through both the native details screen and PostgreSQL.
- Screenshots: `docs/qa/2026-09-11-mobile-operations/android-keyboard.png` and
  `android-detail-large-text.png`, plus `android-alerts-on.png`. They contain only
  synthetic QA data. Emulator text size was restored to 1.0 after the 1.5 test.
- Fresh native iOS QA created `iOS-qa-0912-1`, load
  `b5d1616d-40b7-4044-a281-7867c7ed6640`, and saved pickup address
  `Synthetic iOS pickup address`. PostgreSQL confirmed scheduled delivery Sep 13
  and a null actual delivery date. The dirty-back prompt was verified. After a
  fresh launch at accessibility-large text size, the multiline field and Save
  button were fully visible with the software keyboard open. The native Files
  picker opened and was cancelled; no iOS attachment or viewer acceptance is
  claimed. After the selector fix, the same mounted detail passed direct
  InTransit → Pending → InTransit changes: each PATCH returned 200, a fresh GET
  agreed, and the native label updated immediately without navigation or remount
  (latest QA snapshot 193). Full iOS operations acceptance remains pending.
- Warm iOS Settings changes from large to accessibility-medium reproduced clipped
  labels without relaunching the app (PID 17722). The load editor now keys only
  its inner FieldScreen by iOS font scale; draft state remains above that subtree.
  Warm accessibility-medium → extra-large → accessibility-large transitions then
  retained unsaved reference `Font-transition-UNSAVED`, showed complete labels,
  and kept the dirty-back prompt. Discard restored the original reference without
  a database mutation (D-2026-0911-39).
- iOS captures, copied unchanged into `docs/qa/2026-09-11-mobile-operations/`:
  `ios-warm-font-transition-unsaved-reference.jpg` records the retained draft and
  labels; `ios-accessibility-large-multiline-keyboard.jpg` records the complete
  multiline field above the keyboard; `ios-accessibility-large-save-visible-keyboard.jpg`
  records the fully visible, disabled Save changes button above the keyboard.

## Local QA resources and resume recipe

All data below is disposable and isolated from production.

- PG18: `/private/tmp/haulspan-mobile-ops-pg`, port 55449, database
  `haulspan_mobile_ops`; local trust roles `mobile_ops_owner` and `rls_app`.
- Next production build on localhost 3137, session 10725; local MinIO endpoint
  9095, disposable container `haulspan-mobile-ops-minio-0911`, bucket `mobile-ops-qa`.
- Local synthetic session proxy restarted as session `98284`, with renewed local
  sessions: 3138 owner, 3139 dispatcher,
  3140 readonly. Private seed file `/private/tmp/haulspan-mobile-ops-ui-seed.json`
  must not be printed. Organization `cmtxjy8r40000s58oe0dmlgqn`.
- Emulator `emulator-5554`, AVD `HaulspanOpsQA` stored under `/private/tmp`, API36
  Google Play arm64, 1080×2400 at density420. This is not the user's phone/AVD.
- Metro session 47989: port8083, `NODE_OPTIONS=--dns-result-order=ipv4first`,
  `EXPO_PUBLIC_API_ORIGIN=http://127.0.0.1:3138`, demo false. adb reverse 8081→8083,
  8083→8083 and 3138→3138. Debug preference points to 127.0.0.1:8081.
- UI helper `/private/tmp/haulspan-ops-ui.py`; invoke with `python3`, not `python`.
  It uses fresh accessibility trees and verifies the focused field before typing.
  It only scrolls downward; start near the top when looking for earlier fields.
  Do not auto-swipe through the keyboard. Fast Refresh can reset drafts when
  provider imports change, so freeze runtime files during a multi-step UI journey.
- Dedicated iOS Simulator: `19FF0389-C4F9-4F9E-89F6-1EC931F52D10`,
  Haulspan workflow QA 0911, iOS 26.5. Use this QA device, not the user's Simulator.

## Remaining release work

Await the explicit Google Cloud Terms answer, then complete the authorized sender
setup/upload and actual Android push delivery. Finish HTTPS viewer acceptance,
iOS attachment validation and final native workflow acceptance.
The root gate, final mobile gate v4 and both final JS bundles are green.

Prepared versions remain repository `0.11.0.0`, iOS `2609.09.10` and Android `12`.
Runtime source is frozen. All eleven provenance sources were audited and semantic
validators passed. The coordinator reviewed the selector-only provider delta
from the previous `3302e713…` pin, derived the new digest and applied it to both
pin locations:
`f41b617ead531e28ba8288279c5b328e752c6ef233de8a93b048076ce370cdfb`.
The audit is appended to `docs/mobile/RELEASE_SOURCE_PIN_LOG.md`.
A source pin or successful local bundle is not evidence of distribution.

Then use the required PR/review/deployment flow. Deploy the backend migration and
drain old server writers before distributing the sequenced client. Any rollback
must retain the registration fence. Verify remote build numbers before starting
the prepared TestFlight/Android builds. No public store release is established by
this wave; prior iOS 2609.09.9 and Android APK 11 remain the distributed builds.
