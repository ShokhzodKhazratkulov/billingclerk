# Driver workflow policies — 2026-09-11

## Scope and release state

The owner authorized implementation of scheduled rig PTIs, external broker cargo
inspections, and COP/COD collection reminders. They correctly identified that COP
was missing. This change adds COP throughout creation/editing, driver execution,
office collection review and financial eligibility. Public identity remains
Haulspan, and light mode is the primary native acceptance reference.

Worktree: `/private/tmp/haulspan-driver-workflow-0911`.
Branch: `feat/driver-workflow-policies-0911`, based on `384aa240`.
Implementation commit: `567474a0`.
The original checkout's foreign defect-log edit was not touched.
The owner subsequently authorized deployment, TestFlight, and Android test distribution.
Production is live on release commit `0fce196d`; final mobile distribution status is
recorded in the release verification section below. The previous `2609.09.8` build
does not contain this implementation.

Product rules: `docs/mobile/2026-09-11-driver-workflow-product-plan.md`.

## Implemented behavior

- Optional routine PTI defaults to one driver/rig report per carrier calendar day.
  Carriers can require daily, every-other-day, weekly, before-loading and
  after-unloading reports. Event reports have distinct operation identities.
  New-defect, changed-rig and after-repair reports remain available.
- Report detail includes signing/completion/receipt times, GPS outcome and safety
  evidence. Archive is reversible and does not reopen a completed daily occurrence.
  Required missing reports are enforced on the server and have attributable office
  exception paths. Unsafe equipment remains independently blocked.
- Required operation tasks retain their original driver, rig, policy and event
  after reassignment or policy changes. Trip administrative closeout reads missing
  obligations even when the assigned driver changes. Physical delivery is recorded
  before an after-unloading report becomes due.
- Carrier broker defaults and explicit per-load overrides select Central Dispatch,
  CarsArrive Plus, Super Dispatch, VINlocity, Carpool or Ship.Cars. External loads
  use the four movement steps without duplicate Haulspan cargo inspections.
  iOS/Android links open the verified store listing; this is not a provider API
  integration or proof that the driver completed an external inspection.
- A post-delivery question persists an actor/policy/vehicle-bound answer through
  an offline outbox. Dismissal survives navigation within the app session; unresolved
  work remains in Today. Dispatch reviews actual broker BOL/POD documents separately
  at `/external-inspections`; a driver's Yes cannot become invoice evidence.
- COP is collected at pickup, COD at delivery. Explicit amount/payer/instrument
  instructions are supported. Full, partial or no-collection reports enable the
  applicable physical movement and route issues to office review. Reports and
  acknowledgements do not create payments or settle balances. COP payroll recovery
  is off by default; COP and COD remain excluded from factoring/ordinary AR paths.

## Compatibility and database

Three additive migrations were applied to a disposable PostgreSQL 18 database:

1. `20260911053723_driver_workflow_policies`
2. `20260911055648_external_inspection_vehicle_identity`
3. `20260911062741_pti_operation_context`

New tenant tables have forced RLS and composite tenant foreign keys. Attestation
and exception evidence is append-only for the runtime role. Scheduled PTIs use a
partial unique occurrence key that excludes void reports; archived reports still
occupy the occurrence. Legacy reports with no occurrence retain their meaning.

New native movement commands carry `driver-workflow-v2`. Existing durable commands
keep their original body/request ID. A fresh replacement is offered only after a
definitive capability refusal; ambiguous requests retain their identity. The server
must ship before a binary using the new fields and policies. A rollback after
operation snapshots or submission fences exist must understand those authorities;
do not roll back to a writer that ignores them.

Production was measured read-only during discovery: COP absent, COD 151 loads,
BILL 1,572 loads, one PTI. Those discovery measurements preceded release. The authorized production migrations
and synthetic smoke described below have now completed.

## Running-system evidence

Evidence directory: `/private/tmp/driver-workflow-qa` (not committed; it includes
local synthetic session credentials and must not be published wholesale).

The dedicated iPhone 17 / iOS 26.5 Simulator ran the real native app against a
locally built Next.js server and PostgreSQL 18 through a loopback-only test proxy.
It used synthetic driver, rig, broker and loads, with light appearance.

- `QA-0911-BILL`: all four movement steps, delivery question and confirmed answer;
  office API received the exact vehicle/VIN attestation while documents remained due.
- `QA-0911-COD`: no pickup collection question; $450 due at delivery; Delivered
  unavailable until the collection report; server recorded the delivery-stage report.
- `QA-0911-COP`: $225 due at pickup; Picked up unavailable until the report;
  movement then advanced and delivery completed without another collection
  requirement. The confirmation was dismissed; navigation to Today did not reopen
  it. `dismissal-final.json` preserves the resulting accessibility snapshot.
- `db-proof.json`: both collection rows, original movement contexts, and zero
  `InvoicePayment` rows for the synthetic organization.
- `office-external.png`: actual hydrated production-build office follow-up page.
  `office-review-focus.png` and its log prove document review moves keyboard focus
  to the correct load-specific heading. Empty evidence cannot be approved.
- `pti-today.json`: the real PTI Today endpoint returned 200 with the assigned rig
  after the enriched-equipment Prisma predicate regression was fixed.

Shareable screenshots containing only synthetic data are committed under
`docs/mobile/driver-workflow-evidence-2026-09-11/`. The five-zone PTI walk and
unsigned review were also walked on the Simulator. The final signature submission
and archive contracts were tested at the server/database layer; do not describe
this as a complete physical-device PTI acceptance run.

The new external listings still need installed/absent-app acceptance on physical
iPhone and Android devices before describing them as seamless app launches.

## Review and final gates

The frozen-tree built-in Codex review and independent database, TypeScript and
accessibility reviews found actionable failures, which were resolved in this wave.
`docs/DEFECT_LOG.md` records the observations, regression coverage and prevention.
Server validation on the final backend source:

| Gate | Result | Local evidence |
| --- | --- | --- |
| Root suite | 10,310 passed; 926 conditional tests skipped | `/private/tmp/driver-workflow-root-tests-final4.log` |
| Explicit PostgreSQL/RLS suites | 32 passed | `/private/tmp/driver-workflow-db-final2.log` |
| Root TypeScript | Passed in the final production build | `/private/tmp/driver-workflow-next-build-final3.log` |
| Root lint | Full lint plus scoped final repairs passed; no new errors | `/private/tmp/driver-workflow-root-lint-final.log` |
| Root LOC ceiling | Passed | `/private/tmp/driver-workflow-root-loc-final.log` |
| Next production build | Passed | `/private/tmp/driver-workflow-next-build-final3.log` |
| Full mobile gate | 3,873 native tests and 152 release tests passed; typecheck/lint/LOC passed | `/private/tmp/driver-workflow-mobile-gate-final3.log` |
| iOS and Android Hermes export | Passed with the approved Haulspan origin | `/private/tmp/driver-workflow-native-export-final4.log` |

The final evidence-writer review reproduced delayed rig-A copies crossing onto
rig B. All four evidence mutations now verify the owning request inside the store
lock; ten race tests pass and the reviewer closed the finding. A final database
review also caught the TMA load-owner/Driver inversion; the corrected rollback-only
PG18 probe observes serialization without deadlock. Evidence:
`/private/tmp/pti-tma-corrected-lock-probe.log` and
`/private/tmp/driver-workflow-pti-evidence-race-after.log`.

The final production-build API smoke returned 200 for the native PTI Today request
(with its required timezone), native external follow-ups and office external
follow-ups. The exact observed client URLs and results are in
`/private/tmp/driver-workflow-qa/final-api-smoke.json`.

## Local environment recipe

The isolated PG18 cluster is `/private/tmp/pti-wave7-pg18-0910`, port `55448`,
database `driver_workflow_0911`; owner `pti_owner`, runtime `rls_app`.
The QA Next.js server binds `127.0.0.1:3107`; driver and owner proxies bind
`127.0.0.1:3110` and `:3111`. Metro binds localhost port `8081`.
Simulator UUID: `19FF0389-C4F9-4F9E-89F6-1EC931F52D10`.
The task-owned Metro, Next.js and synthetic-session proxies were stopped after
QA, as was the app on this dedicated Simulator. Source, logs and the isolated
database remain available for review; no shared database cluster was stopped.

Use `npx next build` for local validation. Do not run the root `npm run build`
wrapper against an inherited production URL: it runs migration deployment.
Root TypeScript needs `NODE_OPTIONS=--max-old-space-size=8192` on this host.
Use the mobile package's compiler through `npm run mobile:typecheck`.
Release guard tests need unsandboxed process discovery; the measured busy-host
buffer limit was corrected to 16 MiB while retaining timeout and overflow refusal.
Before the next Vercel deployment, update the outdated CLI with
`npm i -g vercel@latest` (session notice: 59.10.0 → 59.15.1).


## Release verification — 2026-09-11

- PR [476](https://github.com/ums222/BillingClerk/pull/476) merged at 12:22:28 UTC to
  `0fce196d2f654f8567bc44431f697d2dd69dfcd0`. Its tree exactly equals tested/EAS source
  `1c78bfdbd920b2cc17506fd7585ecedc2b98d606`. The established production branch
  `release/mobile-pti-push-20260812` advanced by fast-forward, without rewriting history.
- Production [deployment](https://vercel.com/clarityclaimai/billing-clerk/8fNjeDXLxefyCFgMWtFoCbWPmVmu)
  `dpl_8fNjeDXLxefyCFgMWtFoCbWPmVmu` reached Ready at 12:26:10 UTC and owns
  `https://www.haulspan.app`. All three additive migrations finished successfully;
  the build's actual runtime connection passed as `rls_app`, NOBYPASSRLS and non-superuser.
- Owner-readable catalogs confirmed forced tenant RLS, composite tenant foreign keys,
  validated constraints, the active-occurrence partial unique index, and SELECT/INSERT
  only on retained inspection tables. UPDATE/DELETE/TRUNCATE are denied to `rls_app`.
  The migration connection cannot SET ROLE to `rls_app`; runtime identity was therefore
  measured by the mandatory production build gate, and effective ACLs by explicit role
  catalog checks. No credentials were exported from Vercel.
- After a full five-minute old-request drain, all **47 production HTTP checks passed**:
  anonymous 401s, PTI settings required-weekly/optional-daily roundtrip and archive 404,
  customer/per-load broker policies, BILL/COP/COD four-stage movement, legacy refusal,
  collection-stage gates and replay receipts, three driver answers and office follow-up.
  Persistence confirmed 12 movement receipts, two field collection reports, three
  attestations, **zero InvoicePayment**, zero PTI reports and zero uploads. The exact
  two synthetic sessions were revoked; the complete inspected fixture graph was removed.
  No real customer, load, payment or inspection was changed by this smoke.
- Vercel returned no 5xx log counts for the new deployment after promotion and smoke.
- On release source `1c78bfdb`, the full server suite passed **10,314 tests** in 1,112
  suites; 926 conditional tests remained skipped. The earlier explicit PG18 suite passed
  32. Final TypeScript/lint/LOC, 3,873 native tests, 152 release checks and 46 pin checks
  passed; root lint has 24 baseline warnings and no errors. The Vercel preview and actual
  production builds passed. Bootstrap permissions also passed four guards and 75
  rollback-only effective-privilege checks across all five documented recipes.
- GitHub Actions remained unavailable: run `34598202736` concluded `startup_failure`
  at `BuildFailed`, with zero jobs and check runs, matching the preceding five main runs.
  GitHub refused a retry. This is **not** recorded as passing CI; local gates and the
  separate Vercel builds supplied release validation.

### Mobile artifact and distribution evidence

- iOS build `d14a2d9e-cc64-4911-b944-35fe779bf3bf`, version `1.0.0`, build `2609.09.9`,
  finished in EAS. The downloaded IPA passed `verify:ios:release --distribution app-store`
  for signed arm64, `com.billingclerk.ios`, native Google auth, approved
  `https://www.haulspan.app` origin and reviewed digest `198c1cebecdc3109a3d2367e1342f6e730360e7e980d7157ee52bcaacbc75034`.
  IPA SHA256: `062731b127663195847ff2943ca8ac0e4c41166d4d5aa9918cf2134c5d7a4177`.
- TestFlight submission `684d4401-e960-4c4f-936f-019b58cc265f` was accepted for the
  existing `Team (Expo)` group. Apple build `fcd8e943-29fa-4b03-9ad2-4ce916d69b8a`
  (`2609.9.9`, Apple's normalization) is VALID, nonexpired and IN_BETA_TESTING.
  Direct authenticated App Store Connect reads confirmed the exact build belongs to
  Team (Expo), with `isInternalGroup=true`. The 912-character English test notes were
  saved to the existing localization and verified by a fresh read; SHA256
  `f0841388cc8ef98309e57dd898e738e915e2ec4aa07d102848013d3a0081a591`.
  The browser session had expired; the already-authorized EAS-hosted ASC key was reused
  inside one process, with no credential export, new key or access change.
- Android build `613f6e6e-1af0-48f3-8074-e9b08db93e0a` is the signed internal preview APK,
  versionCode `11`, version `1.0.0`, package `com.haulspan.android`. The APK passed
  apksigner v2 verification with unchanged certificate SHA256
  `f93ec95a715f7b04febf6cea266209d77149e513119173ebfbe55aec382b0f4c`,
  manifest/package/name/version checks, and absence of SYSTEM_ALERT_WINDOW/DUMP.
  APK SHA256: `4b3c7a5002f37198d8caacd53d8d9883a05ccf1ceec798c473560dd87eb6f009`.
  A fresh disposable Android16 ARM64 emulator installed versionCode11 and cold-launched
  MainActivity in 1,098 ms. The signed app rendered its Haulspan sign-in screen in light
  mode with aligned, unclipped logo/text/action; screenshot:
  `docs/mobile/driver-workflow-evidence-2026-09-11/android11-release-light.png`.
  [Install APK](https://expo.dev/artifacts/eas/1hoUniiWoEQ5KEEJxQkWL89SBq7fpA1mt5IGfzcINjY.apk).
  The Google action opened Chrome's first-run screen; new browser terms were not
  accepted and no account credentials were entered. This verifies external browser
  launch, not a complete authenticated Google flow. The Android CLI layout helper
  reported a version-string mismatch; standard SDK UIAutomator supplied the actual
  accessibility tree. This is internal Android testing, not a Google Play release.
- Both builds use source `1c78bfdb`; the merged production source has identical files.
  Physical camera/signature and installed third-party broker app acceptance remain
  phone-test items, as stated above.

### Release recipes and traps

- Do not add `--what-to-test` to EAS Submit on the current plan: EAS definitively rejects
  the `changelog` parameter before scheduling as Enterprise-only. Retrying the same
  verified build without that option succeeded. Add notes through App Store Connect.
- Read-only cloud status: `eas build:view EXACT_ID --json`, `eas submit:view EXACT_ID --json`,
  and `eas submit:status --platform ios --profile production --json --non-interactive`.
  Verify Apple processing and the exact internal group, not only EAS scheduling/upload.
- The local rehearsal caught Prisma P2010 because a SELECT advisory-lock query returns
  PostgreSQL `void`; use awaited `$executeRaw` for that lock. The corrected frozen smoke
  SHA256 is `d8dec0cb8edb520d64ec3cadc594326c69420a2c9dde172b7ae02f56519e2f29`.
  Its only local adaptations were loopback origin, database-host guard and cookie prefix.
  Both the local and production runs passed all 47 requests and guarded cleanup.
- Root-only scripts consume only the exact needed DATABASE_URL/BETTER_AUTH_SECRET keys
  in process. Do not publish temporary status JSON containing signed build-log URLs,
  or the broader local QA directory containing old synthetic session material.

### Local release evidence

- `/private/tmp/driver-workflow-release-root-tests.log`
- `/private/tmp/driver-workflow-release-mobile-gate.log`
- `/private/tmp/inspection-bootstrap-local-privileges.log`
- `/private/tmp/driver-workflow-prod-predeploy.log`
- `/private/tmp/driver-workflow-prod-role-diagnostic.log`
- `/private/tmp/driver-workflow-prod-postdeploy-catalog.log`
- `/private/tmp/driver-workflow-release-local-smoke2.log`
- `/private/tmp/driver-workflow-prod-live-smoke.log`
- `/private/tmp/driver-workflow-ios-artifact-verification.log`

- `/private/tmp/driver-workflow-android-signature.log`
- `/private/tmp/driver-workflow-android-metadata.log`
- `/private/tmp/driver-workflow-android-window.xml`

### Task cleanup

The local Next rehearsal server and both task-started Android emulator processes were
stopped. The disposable Android AVD was removed only after process exit; the original
medium_phone userdata was not cleared or upgraded. Shared PostgreSQL18 remains running.
The original checkout still has only its foreign defect-log edit and untracked product
plan; release work stayed in the isolated worktree. IPA/APK, sanitized verification logs
and the screenshot remain as local evidence.

- `/private/tmp/driver-workflow-asc-maintenance-status.log`
- `/private/tmp/driver-workflow-asc-notes-verification.log`
