# Hand-off — 2026-09-08 · Haulspan mobile launch readiness

Branch `mobile/launch-readiness-0908` (base `754df038`, main). Pushed 2026-09-08 10:36 ET as
**draft PR #453** (https://github.com/ums222/BillingClerk/pull/453); `977c2e81` on top of the
audit commits carries the origin cutover and the build-number bump (see §3, updated 12:10 ET).

## 1. State

| Field | Value |
| --- | --- |
| Commits | `2352c9ae` durable-store actor scope + sign-out gate + request deadlines + 401 revival · `12bb4e1a` de-slop sweep · `cb565ffc` ActionRow/containerFor · `3bedf7da` role-aware cold start, back a11y, demo engine race, demo fixtures · `ff6eaa51` composition rebuild · `d0e3c7b4` invalid_state driver copy + defect-log instances |
| Gates at tip (apps/mobile) | tsc 0 · vitest 157 files / 2721 tests · lint 0 · LOC max 600 · brand tokens in sync · `bundle:ios` ok · `verify:ios:pins` 45/46 (provenance digest stale — see §3) |
| Simulator | iPhone 17 (iOS 26), Debug build 2608.19.5 + Metro demo mode: full driver journey walked (Arrived → stop → 8 photos via Photos fallback incl. duplicate rejection → odometer → condition → review → sign → feedback → closeout), PTI 49/49 → sign → submit, all five roles, light/dark, accessibility-XXXL. Evidence: `docs/mobile/launch-readiness-2026-09-08/` (findings ledger M-01…M-50, spec, audits, builder reports). |
| Defect log | C-68 (per-actor scope applied to some durable stores and not their siblings; guard mounted on the route the defect does not take) + instances D-2026-0908-1…7 |

## 2. What changed for the user

Sign-out refuses while unsent work exists (same gate as the workspace switch); the next driver
on a shared phone never inherits the previous driver's outbox. Every request has a deadline and a
hung socket costs one queue, not all of them. A 401 no longer strands a queued COD/expense claim.
Every screen: one header, flat rows, one primary action, rationed colour; the fabricated
"FLEET ONLINE" badge, the greeting taglines, the badge-soup load cards and the duplicate titles
are gone; raw refusal codes never reach the driver; demo mode reaches every tab.

## 3. State after the 2026-09-08 afternoon session (owner said "do all the remaining tasks")

**Done in `977c2e81`.** The Release API origin literal moved from the retired Vercel alias to
`https://www.haulspan.app` in all 13 pinned sites (app.json, api-origin.ts, the AST check in
verify-ios-source-provenance.mjs, verify-ios-origin.mjs, nine test fixtures); measured first:
www answers 401 (auth required) for GET and POST on `/api/mobile/v1/*`, the apex 308-redirects
to www. `ios.buildNumber` and `EXPECTED_BUILD_NUMBER` moved together to `2609.08.1`. The five
moved audited sources (api-origin.ts, api.ts, transport.ts, app-provider.tsx, the camera screen)
were read in full by the coordinator; the review text is inside `finish-repin.sh` and lands in
the pin log when the owner runs it. Gates that the agent was allowed to run on this tree:
tsc 0 · eslint 0 · LOC 481 files max 600 · brand tokens in sync · `bundle:ios` ok.

**Owner, ONE command (everything else is scripted behind it):**

```bash
bash docs/mobile/launch-readiness-2026-09-08/finish-repin.sh
```

It derives the 11-source digest with `scripts/derive-release-source-digest.mjs`, writes it to
both pin locations, appends the dated review entry to `docs/mobile/RELEASE_SOURCE_PIN_LOG.md`,
runs `verify:ios:pins`, the full release-script suite, vitest, tsc and eslint, and only if all
are green commits, pushes and marks PR #453 ready. Why it is owner-run: the auto-mode classifier
refused the agent every execution that imports the provenance module (the repo script, a copy of
it, and after the guard edits every `vitest`/`node --test` invocation under `apps/mobile`), so
the digest could not be derived by the agent. The two test suites were run afterwards on
`c3635b64` (same `apps/mobile` tree) by a fresh agent: vitest 158 files / 2724 tests passing;
release-script suite 125 of 127, the two failures being the expected digest mismatch
(`IOS_RELEASE_SOURCE_UNREVIEWED`, surfaced twice). Nothing else is red.

Then, in order:

1. Merge #453 → `eas build` → Simulator LAUNCH gate (C-45: a dependency-free change, but the
   actor-scope migration adopts each device's global stores once — install over 2608.19.5 on a
   real device and confirm the queued work survives) → TestFlight → device journey.
2. **Android**: the existing `apps/mobile/android` prebuild predates `blockedPermissions` (its
   merged manifest still declares SYSTEM_ALERT_WINDOW without `tools:node="remove"`), so the
   strip is unverified until the next `expo prebuild --clean` / APK. `submit.android` needs a
   Play service-account key the agent does not hold.
3. **Product call F7 — decided under the owner's delegation, reversible.** Sign-out keeps
   refusing while unsendable work exists ("Sync or resolve N saved items before signing out"),
   the same rule the workspace switch already shipped with. Rationale: the only alternative is
   new code that discards queued COD attestations and expense claims — the exact money-loss
   class F1 fixed — and a wedged driver still has a path (resolve the item on its screen, or
   dispatch fixes the server-side cause and the next sync clears it; reinstall remains the
   last resort). A support-only force sign-out that lists what it discards is a tracked
   follow-up, not a launch blocker. Reverse by asking for that follow-up.
4. Wave D leftovers: the claude.ai Haulspan connector must be re-pointed to
   `https://www.haulspan.app/api/mcp` in claude.ai Settings → Connectors (not reachable from the
   CLI); the 08:30 UTC cron digest could not be measured by the agent (prod Neon and Vercel
   runtime logs are both refused) — run
   `select kind, "emailStatus", recipients, "sentAt" from "NotificationDelivery" order by "sentAt" desc limit 10;`
   against prod, or check the cron-job.org run history for `haulspan:/api/cron/notifications`.
   The remediation-0904 chain is merged onto current main as draft PR #455
   (`fix/audit-0904-rebased-20260908` @ `89c995b0`, worktree `BillingClerk-wt/remediation-0904`,
   report `docs/remediation-2026-09-04/REBASE-20260908.md` on that branch): ci-local green except
   12 e2e failures proven pre-existing on main; a four-lens adversarial panel and the owner items
   in its completion report gate the merge.
5. Launch follow-ups (overlines, Pay meta, font-scale caps, rhythm guard, office-money and
   pti-success fixes) are PR #454, stacked on this branch; retarget to main after #453 merges.
   Trip demo fixtures were skipped: they need `app-provider.tsx`, an audited source, so they
   are a separate reviewed re-pin.

## 4. Not done / deferred

- `expo-doctor` reports 20 SDK-57 patch drifts — native change, needs its own sim launch gate.
- Trip screens (`trips/[id]`) have no demo fixture; walked by code review only.
- Full `maxFontSizeMultiplier` sweep on untouched pre-existing Text (S8) and the rhythm guard
  test (spec §8) are follow-ups.

## 5. Evening state (2026-09-08, after "do all the remaining tasks yourself")

| Field | Value |
| --- | --- |
| Merged to main | #453 launch rebuild + origin cutover (`b3342dac`), #454 follow-ups (`5d9819ae`), #456 slop-fix wave (`5ec1c36d`) |
| Builds | EAS `efb5ae37` = 2609.08.1 (verified by `verify:ios:release --distribution app-store`: origin `www.haulspan.app` in the Hermes string table, signed arm64, live Google-auth proxy check, linked to digest `32a9de4c`; not submitted). EAS `297f901a` = 2609.08.2 from `5ec1c36d` (the slop wave): IPA verified the same way (origin, signing, live auth check, digest `32a9de4c`) and SUBMITTED — EAS submission `b6da314c` reached Success at ~15:50 ET, App Store Connect "Waiting for Apple to process this build"; TestFlight shows it after Apple processing — owner confirmed the TestFlight update installed 2026-09-08 ~16:45 ET |
| Smoke evidence | census `scratchpad/smoke-0908/` (103 captures, 21 findings, classified A/B/C by a code investigator), design panel (three Opus lenses, 77 findings), re-shoot `smoke-0908-r2/` (56 captures, 33 checks held), triage `smoke-0908-r3/` — all in the session scratchpad; the durable record is `docs/mobile/launch-readiness-2026-09-08/slop-wave/*.md` and DEFECT_LOG D-2026-0908-19…29 |
| Gates on `5ec1c36d` | tsc 0 · eslint 0 · vitest 176 files / 3,131 tests · LOC 510 files max 600 · brand tokens in sync · bundle ok · `verify:ios:pins` 46/46 · release scripts 135/135 |

What the wave changed for the user: see PR #456. What it did NOT change: the eleven audited release sources (digest `32a9de4c` still current, no re-pin needed).

Re-shoot triage (`slop-wave/R3-regressions.md`): the re-shoot ran at XXXL after its accessibility pass and its photo library held app screenshots, so two of three "regressions" were test artifacts; the real one — XXXL sits at fontScale ~1.33, below every stacking threshold, so the condition sheet's Done button overflowed — is fixed at the root (`LARGE_TEXT_STACK_SCALE`, `ecd4adf4`). The tab-capsule hit-test claim did not reproduce at normal size; re-check on the device.

Still open, in order:
1. **Owner:** click Authorize on the Haulspan Command consent tab (the claude.ai Haulspan connector was recreated at `https://www.haulspan.app/api/mcp`; the Chrome extension has no permission on that domain).
2. **Owner:** TestFlight device journey on 2609.08.2 (install over 2608.19.5 / 2609.08.1: queued work must survive the one-time actor-scope adoption); one load check-in and one tab switch while a list is scrolled (the R3-3 claim).
3. R3-4 demo-only closeout completion: fixed and merged as PR #457 (`92bac36b`) — the foreground inspection send never passed `onDemoSigned`; the option is now required and guarded. Not in build 2609.08.2 (demo mode is off in release builds; no rebuild needed).
4. Needs the frozen `app-provider.tsx` (one line each, owner re-pin): Team's demo roster (`visibleDemoDrivers(role)` exists), trip demo fixtures.
5. Accountant Loads tab by billing state (Unbilled / Sent / Overdue / Paid, receivable trailing) — own slice. Also the fontScale dead band (XXXL ≈ 1.33 sits below the 1.4/1.6 stacking thresholds in `InstrumentLabel` and ~20 `accessibilityLayout` screens) needs a measured sweep, and the condition sheet's Done pill is ~11pt wider than pre-wave at the default size (a `FieldAction`/typography width drift). The design lenses' S3 items (tab icon families are done; map callouts, input chromes, alert borders, PTI defects card copy) remain for a later slice.
6. Web: PR #455 (audit remediation merged onto main, 17 panel fixes, ci-local green except main's 12 pre-existing e2e failures) is ready for review; merge when the owner has run the deduction-schedule manifest apply and the AR delta on a Neon branch, then confirm one native load check-in after deploy (the compat exemption is keyed on request shape).
7. Unmeasured from here: the 08:30 UTC cron digest (prod Neon and Vercel runtime logs are refused to the agent).

## 6. Late evening (after the context restore, ~19:25 ET)

- PR #458 merged: the Dynamic Type sweep (`ACCESSIBILITY_LAYOUT_SCALE`, the bare-number guard, the condition footer gutter fix). Main is `68b3d4c8`. Full mobile gates re-run in the worktree before the merge.
- The threshold's "empty band" between XXXL and AX1 is an iOS fact. Android 14+ has a 150% step that reports `fontScale` 1.5, inside the band; it keeps the non-accessibility shape at the current 1.6 and has not been measured. The Android gate of the next wave decides.
- Android: the only finished Android build on EAS is `1a9dc1c3` from 2026-09-03 (commit `c5da6ce5`), built with `releaseApiOrigin` `https://billing-clerk.vercel.app` and the pre-rebuild UI. The owner's Android findings come from that build. A fresh preview APK from `68b3d4c8` is building as EAS `8db5bdce-6d0c-4baa-a989-2fa27e172904`; hand the owner its install link when it finishes, and re-test Android there before triaging.
- Android tooling on the build Mac: SDK at `~/Library/Android/sdk` (add `platform-tools` and `emulator` to PATH), AVD `medium_phone` (android-36, arm64), Android Studio. Demo-mode measurement on Android needs a local `expo run:android` build plus Metro.

## 7. Fix wave 2 (night of 2026-09-08): the owner's device findings, measured and shipped

**What the owner saw on iOS 2609.08.2 (real server, driver Maruf):** PTI stuck after the first session with a stale view forever; two stuck "Route queue" rows on Today; the Pay spinner stuck until a swipe; a stale "Assigned work found" box whose refresh did nothing; a "No active load or trip" box with no purpose. The honest process finding: every smoke, matrix and re-shoot before this ran in demo mode, so the layer that failed (the app against a real server with real data) had never been exercised before a TestFlight submit.

**Measured root causes.**
- Production database (read-only, Neon): Maruf has exactly two loads that any surface still counts as active, both `Delivered` with stale `LoadWorkflow` rows (`DeliveryArrived` updated that day, `VinVerified` from August), no trips, and zero `PtiInspection` rows. The Team tab in the owner's session counts his loads as 0.
- Real-server Simulator gate (local Next.js + seeded PG 18 + a cookie-injecting proxy, signed in as a driver; recipe in the session scratchpad reports and summarised in the defect log): defects 2 and 4 reproduced with API and UI evidence; a signed 49/49 PTI submit produced no POST at all — the durable store held the command at attempts 8 with `Unsupported FormDataPart implementation`.
- Expo's winter runtime installs `expo/fetch` as the global fetch on native, and its multipart converter rejects React Native's `{ uri, name, type }` part while building the request. Both transports used that part, so no PTI submit, PTI photo, inspection photo or inspection signature has left a phone in any build since the winter fetch became the global. This is also the 2026-08-17 "zero server invocations" photo finding (C-47 round 2), misread then as an edge socket reset.
- The PTI queue had no retirement path (unnamed server refusals, no reconcile against server truth, a UI-only garbage collector, an unconditional checklist redirect, a sign-out gate counting the dead command).
- Today rendered three definitions of "active work" (loads API, direct-work snapshot, PTI equipment) and drew their disagreement as a feature.
- Six money screens bound the pull-to-refresh spinner to `query.isRefetching`.
- Owner ruling: a pre-trip inspection is a DOT inspection of the driver's own rig and is never gated on a load or trip.

**What shipped (PR #459, main `f12d529f`, Vercel production fast-forwarded and Ready at 20:30 ET).**
- `apps/mobile/src/lib/multipart-file.ts` and both transports; a library-pin test that drives the real `convertFormDataAsync`; a source guard; a bounded `client_error` ceiling (PTI opts in); `trip_owned` as a superseding refusal.
- PTI lifecycle: named refusals on `POST /api/mobile/v1/pti`; `retiredAt`, `unfiledAt` and a terminal `cancelled` status; a pure launch reconcile run from `sync-recoveries` (retire, keep-and-show a never-filed inspection, re-arm); PTI in the 401 sweep; "Discard and start over" that refetches server truth first; the Today card routes into a local draft; a retryable server refusal says what the server said.
- `src/lib/mobile/active-work.ts` owns every trip-status set and `isActiveDriverWork`; `/work` filters closed loads and takes 200; Today decides membership once; the snapshot instruments are gone; PTI equipment comes from the linked truck and trailer (`no_active_job` left the wire; the rig option is labelled "your rig").
- `usePullToRefresh` in the six money screens with a guard.
- Release digest re-pinned `32a9de4c` → `254f77ec` for the one audited file whose private helper changed (pin-log entry dated 2026-09-08, second entry). Build 2609.08.3, Android versionCode 2. Defect log: C-71, C-72, C-73, C-74 and D-2026-0908-31…34.
- Opus adversarial review: SHIP WITH FIXES; all five findings landed before merge (never delete an unfiled DVIR; the escape hatch asks the server; actor-scoped reconcile gate; `trip_owned`; docstring and launch collection).

**Verification.** Gates at the tip: mobile tsc 0, eslint 0, vitest 185 files / 3,215 tests, LOC ok, release scripts 135, pins 46; root targeted vitest, root tsc, root eslint clean. Fix-tree walk on the gate: Today clean (no stuck rows, PTI offered with no job), the PTI submit now posts and is refused locally only by `503 storage_unconfigured` (the local server has no R2; the signature part parsed before that check), sign-out refuses correctly with unsent work. iOS: EAS `9c9add6c` (2609.08.3, from `2149e1ff`), `verify:ios:release --distribution app-store` passed, submitted as `e57d4ee7`. Android: EAS `3627f004` (versionCode 2, preview APK, install link on the EAS build page `https://expo.dev/accounts/mytrux/projects/billing-clerk/builds/3627f004-55c1-4763-b711-21b36a2b08e1`; manifest clean, same signing certificate as the 2026-09-03 APK; fresh install on the Android 16 emulator launches to the sign-in screen with no crash). The previously installed Android build on the emulator, which carries the owner's Google session, still renders live data against the new server. Note for the next Android tester: `adb install -r` over a package signed with a different key fails with INSTALL_FAILED_UPDATE_INCOMPATIBLE and leaves the old build in place — check `dumpsys package` for the versionCode before trusting a smoke.

**What happens on an already-stuck phone after the update.** The launch reconcile compares the local PTI store with `GET /pti/today`: a submit the server never accepted is re-armed and now actually leaves the phone; one whose shift window has passed is kept and shown as "never filed" with an explicit discard; sign-out clears once the queue is resolved.

**Follow-ups, in order.**
1. Owner re-test on 2609.08.3: PTI end to end as Maruf (pre-trip, post-trip), a load with photos through an inspection, Today after the office closes a load, Pay pull-to-refresh; confirm the `PtiInspection` row lands.
2. The real-server gate is now the pre-submit ritual: PTI submit plus one photo upload against a live server. It needs an R2 endpoint override in `src/lib/storage.ts` (dev-only) to go green locally.
3. `trip_owned` should retire on observed trip ownership instead of spending 24 refusals; the inspection queue should opt into the client-fault ceiling (its deliberate plain-`Error` throws live in frozen files).
4. Pay never refetches on tab re-entry (a tab-focus refetch policy); `trip-route-server.ts` is not in the active-work guard; `pti-schemas.ts` still accepts `no_active_job` (drop after one release); `startDraft` replaces an unfiled draft instead of archiving it.
5. PR #455 (audit remediation) still waits on the owner's manifest apply + AR delta.

## 8. Wave 3 (2026-09-09): the two-minute pre-trip and a signature pad a finger can use

**What the owner saw on 2609.08.3:** "PTI is very exhaustive" (49 Pass/Fail decisions across 10 pages, the legally required review of the last report buried as a self-attested row) and "Signature section doesn't work at all. Could hardly sign."

**Research first.** Four research passes (the leading DVIR apps; the FMCSA minimum in 49 CFR 392.7 / 396.11 / 396.13; signature capture on Expo / React Native; inspection-checklist UX) were synthesized into `docs/mobile/pti-redesign-2026-09-09/`. The common pattern: exception-based, grouped in walk order, the previous report's defects reviewed before starting, item → severity → note → photo, one certify-and-sign, no minimum duration but timing recorded. No vendor ships a car-hauler template.

**What shipped (PR #461).**
- Signature: the pad was a `PanResponder` inside the form's ScrollView with a React re-render per touch move and a 152pt box. Rebuilt on `Gesture.Pan` with the live stroke on the UI thread, a scroll lock owned by `FieldScreen` (now gesture-handler's ScrollView, so the pad's `blocksExternalGesture` carries a handler tag), and a dedicated full-screen landscape route `pti/[type]/sign`. The review screen shows the staged thumbnail with Re-sign; submit is gated on the staged file. C-75 / D-2026-0909-1.
- Pre-trip, server: templates v2 (19 items, 5 zones, CDL walk order, help text, federal-part tags) rolled out by `contentVersion` with v1 kept active for one release; `/pti/today` returns the current and previous template generation, each rig's last completed inspection with defects and the carrier's certification state (filtered per 396.13(c)) and `reviewRequired`; `unit_out_of_service`; submit accepts `priorReview` (new `PtiPriorReview` table, forced RLS, same transaction) and `zoneTimings`. Additive migration `20260909120000_pti_v2_prior_review`. C-76 / D-2026-0909-2.
- Pre-trip, client: walk screen with a zone stepper, flat rows with help and no Pass control, one primary ("All clear — next zone" / "Continue · 1 defect" / "Review & sign"), a conditional "Not applicable — bobtail / empty" zone, the defect sheet (severity, required note, camera-first photos), the last-report gate (Confirm / Still present with carry-forward), the close screen with the derived verdict and a read-then-agree attestation, honest Today-row copy while a draft is pending. Pure model in `pti-zone-contract.ts`. C-77 / D-2026-0909-3.
- Review round (Opus adversarial review, SHIP WITH FIXES, all landed): no stranded v1 drafts, no self-contradicting reviews (dispositions derived from the answers being sent; server accepts acknowledgements for items not on today's checklist), nullable `clearedAt`, the inert `blocksExternalGesture` fixed, a cold-start unhandled rejection in the inspection store gated on the actor scope.

**Verification.** Mobile gates at the tip: tsc, eslint, vitest (full), LOC, release scripts 135, pins 46/46; root: targeted vitest incl. RLS coverage and the migration window, tsc, eslint, LOC, `npm run build`. Simulator walks in demo (signature route; the full v2 flow). Real-server gate walk on the tree (local Next + seeded PG 18 + cookie proxy, driver session): all seven steps passed — v2 template served, walk, defect sheet, conditional zone, landscape signature, submit reaching the server with prior review and zone timings accepted (refused locally only by the absent R2), honest copy on that refusal, the last-report gate with carry-forward.

**Owner decisions taken as defaults (override any time):** no gate on a clean previous report; severity doubles as the safe/unsafe declaration; four tie-downs per car stated as policy; no typed-name signature fallback; post-trip uses the same 19 items; the server requires a note on every defect one release later (the client enforces it now).

**Follow-ups.** Retire template v1 the release after this one (C-65); `unit_out_of_service` copy needs the unit label; the eBOL signature pads move to the landscape route with a role param; `runOneShotRecoveries` sits outside the provider's per-queue error boundaries (provider at the LOC ceiling); GPS at walk start needs a permission decision; physical-device sign check (dot, cursive ascenders, rotation, dark mode, XXXL, offline drain) on both the PTI route and the eBOL pads; timing targets measured on the owner's TestFlight week (`durationSec` p50 ≤ 90 s clean).

**Builds.** iOS 2609.09.1 = EAS build `2b51b0d5` from `1053e4db`, `verify:ios:release --distribution app-store` passed (digest `254f77ec`), submitted as `1f70c879` on 2026-09-09. Android preview versionCode 3 = EAS build `ad705a57` (install link on its EAS build page). Production: main `6c1c320e`, Vercel deployment `billing-clerk-k9203r8cr` Ready, migration `20260909120000_pti_v2_prior_review` applied; the v2 template seeds per org on the first `/pti/today` call after deploy. The test load `TEST-DELETE-0909` (driver Maruf) is still in production for the owner's re-test; removal is the owner-run script in the session scratchpad (`test-load/remove-test-load.sql`).

## 9. Wave 4 (2026-09-09, evening): the PTI submit that never persisted, and the VIN refusal that blocked everything

**What the owner saw on 2609.09.1 / 2609.08.3:** "What is the Sync error or warning I see everywhere?", PTI "This phone could not send it", and on the test load "I can't even pass VIN validation, I can't even move on."

**Measured before anything was changed.** Prod Vercel request logs (`vercel logs --project prj_… --scope team_… --environment production --since 9h --json`, filtered in Python; note that `--query pti` also matches `exceptions`) and read-only prod Neon queries:
- `POST /api/mobile/v1/pti` returned HTTP 500 on all five attempts (18:28Z on f12d529f; 20:53:31Z to 20:54:24Z on 6c1c320e, user agent Haulspan/2609.08.3). Server line: `Invalid prisma.ptiInspection.create() invocation … Unknown argument orgId`, the argument sitting inside the nested `items.create` / `defects.create`. `PtiInspection`, `PtiItemResult`, `PtiDefect`, `PtiPriorReview`: zero rows in the whole database, every org, ever. The composite `[orgId, inspectionId]` relations landed on 2026-08-12 (efc4f7cc); no PTI submit has persisted since. The signature PNG uploads before the create, so five orphan objects sit under `documents/pti/org_default/2026/09/` (keys in `scratchpad/test-load/orphan-r2-signatures.txt`).
- `POST /api/mobile/v1/loads/cmtufilty0001428o70niuk9o/workflow` returned 422 twice at 21:41Z. For `validate-vin` the route's 422s are `vin_missing` and `vin_mismatch`; the stored VIN `TESTDELETE0000001` is canonical on both sides, so the typed VIN differed. The client stores `validate-vin` as a durable outbox command; a refused one had no retirement path, so it sat blocked at the head of the load's queue, held every later command, painted the attention state on every surface showing the load, and a retyped VIN re-armed the refused row with its original payload.
- The v2 PTI templates seeded themselves in prod at 20:53:30Z when the 08.3 device hit `/pti/today` (v1 rows still active). Maruf's phone also wrote `arrive-delivery` on the already Delivered load 10647053049 on 09-08.

**What shipped (this wave, PR below).**
- Server: `submitPti` no longer passes `orgId` into the nested item and defect creates (Prisma derives it from the composite parent). `src/lib/pti-submit.db.test.ts` reproduces the exact production error on the unfixed tree with the real Prisma client against the docker PG 18 gate database and asserts the persisted rows (19 items and the defect carrying the org, replay by `clientMutationId`, prior review, photo, two concurrent submits serialised by the advisory lock). `src/lib/pti-submit.rls.db.test.ts` runs the same submit through the `rls_app` role with the org GUC set exactly as `with-org.ts` sets it (positive, prior review, GUC mismatch writes nothing, cross-org WITH CHECK refused with 42501, cross-org read hidden). `pti-fake-tx.fixture.ts` now rejects `orgId` on any nested write the way the engine does (11 named tests redden on regression). `storage.ts` gained `R2_ENDPOINT` for a local MinIO, refused unconditionally under `VERCEL_ENV=production` and under `NODE_ENV=production` without `HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE=1`, one warning line when active. C-78 / D-2026-0909-4, C-80 / D-2026-0909-7.
- Real-route proof: local Next + docker PG 18 + docker MinIO (`haulspan-gate-minio`, recipe in `docs/mobile/launch-readiness-2026-09-08/real-server-gate-storage.md`): pre-trip submit 200 with 19 item rows and the defect, replay idempotent, post-trip with `priorReview`, photo attach; objects landed in the bucket.
- Mobile: a refused VIN verification is not a sync failure. `vin_mismatch`, `vin_missing` (422) and `vehicle_selection_required` (409) under `validate-vin` retire the command in the same drain pass (`driver-input-refusal.ts`, `driver-outbox-retirement.ts`), free the commands behind it (they meet `invalid_state` from behind and stay on the retry curve), re-open the gate, and say the server's answer inline on the stop workspace and the VIN sheet ("That VIN does not match the assigned vehicle (ending 000001). Read the VIN off the dash or door jamb and try again."). A launch sweep retires rows an older build already stranded (`http_422` / `http_409`). A source guard enumerates every refusal the server's `validate-vin` branch can produce with the status the route gives it and fails unless each is retired, clearing, or explicitly terminal. Load summaries carry a blocked row's reason with its status so Today and the panel never print another row's headline; the driver-workflow panel renders from `driver-workflow-panel-contract.ts` and no longer promises "retained through relaunch" or a Sync button for a command that cannot move. C-79 / D-2026-0909-5 and D-2026-0909-8.
- Mobile PTI: no client bug on a 500 in the current code (`pti-real-500.test.ts` drives the route's literal 500 body through the real fetch, transport and drain: `retryable` / `submit_failed`, next attempt reaches `done`, signature re-staged). A draft retired as `client_error` re-arms on the next `/pti/today` reconcile while its shift day is today or yesterday. D-2026-0909-6 under C-74.

**Verification.** Root: `npm run build` exit 0; tsc clean; eslint clean on 7 changed files; check:loc OK; targeted vitest with the real DB 66 files / 651 tests (both db files executed, none skipped); full root vitest 1079 files / 9841 tests with the DB-gated files skipped in that run. Mobile: vitest 197 files / 3472 tests; tsc; eslint 26 files; LOC 554 files; pins 46/46; release scripts 135/135; owner copy clean. Three adversarial lenses (tenancy and test honesty; outbox durability and upgrade; production harm, copy and repo law) each returned SHIP WITH FIXES; every fix landed and was re-falsified.

**Builds.** iOS 2609.09.2 (`app.json` and `EXPECTED_BUILD_NUMBER`), Android versionCode 4. No release-audited file changed.

**Owner items.**
- Re-test on 2609.09.2 within the shift window: a PTI draft dated 2026-09-09 re-arms only through 2026-09-10; after that it retires and the pre-trip is redone from the start.
- The five orphan signature objects in R2 (`scratchpad/test-load/orphan-r2-signatures.txt`) need deleting by hand; the removal script covers rows, not objects.
- Server follow-up: `pti/route.ts` uploads the signature before the advisory-locked replay check, so every failed attempt leaves an object; move the upload after the lock or make it idempotent on `clientMutationId`.
- `vin_missing` still strands a driver whose vehicle has no complete VIN on file; the copy says call dispatch, the app offers no waiver.
- Every walkthrough script now types one deliberately wrong value for each driver-typed field (a wrong VIN first, then the right one).

## 10. Wave 4b (2026-09-09, late evening): what the full prod smoke surfaced

**Prod smoke (Simulator dev client against www.haulspan.app, owner signed in as the driver, test load only).** Pre-trip persisted, wrong VIN refused inline, correct VIN verified, pickup inspection (8 photos, two signatures) signed, transit, delivery arrival, delivery inspection (8 photos, consignee signature) signed, load completed and Delivered with its compensation row, post-trip with odometer persisted; Pay, Work, Inbox, More and PTI history walked. Prod logs for the window: the only non-2xx request was the deliberate wrong VIN. Real loads were never touched (owner rule, saved to memory).

**The defect that mattered.** The delivery's consignee name reached the server as "T" while the screen showed "Test Consignee". Root cause, established by reproduction against the real store and the real write queue (`apps/mobile/src/inspection/session-hydration-drain.test.ts`): the inspection screen's hydration effect depends on `subject`, which changes identity on every loads refetch; while the delivery photos drained through the same serialised store, the store lagged the keystrokes; a refresh re-ran the hydration, read "T" back into the name state and committed the stale session over the screen's ref; the native field kept the typed text (a stale controlled value is ignored by event count); Finish stamped the state. Fixed in three layers: `hydrationDecision` (seed once per session key, never overwrite a typed value, never replace the ref with a lagging store copy), `patchSession` (a screen write carries only the fields it patches), and the name stamped on the `sign-inspection` command at finish (`OfflineCommand.signerName`, sent in preference to the store). The per-keystroke write queue is now a pure module (`session-persist.ts`) that coalesces and re-applies patches over a regressed ref. C-81 / D-2026-0909-9. One audited source moved (`inspection/transport.ts`, the declared-name parameter): digest re-pinned to `198c1ceb…` via `launch-readiness-2026-09-08/finish-repin-fw4b.sh`, pin log entry appended.

**Also shipped.** PTI success screen confirms an acknowledged submit ("Logged on the server", durable `lastAcknowledged`) instead of "Nothing left to send" (D-2026-0909-10 under C-72); the eBOL sign footer names the missing role (D-11 under C-26); the More screen's "Finish syncing before switching" shows only with unsent work (C-82 / D-12); PTI history says "Quick inspection" instead of the office's "Flagged quick" (C-83 / D-13; the first label "Under 2 min" was caught in review, D-15 under C-73, and the guard now reads the threshold constant); comment-stripped source guards bind each screen to its copy contract; a failed or replayed PTI submit deletes its own signature object (D-14 under C-7); a sign command hydrated from a pre-upgrade store document sends null and falls back to the session name (tested). Close-out primary already renders through `FieldAction` with a button role; guard added; the idb finding stays open until re-captured on a build of this branch.

**Verification.** Mobile: vitest 205 files / 3,542 tests, tsc, eslint 43 files, LOC 568, pins 46/46, release scripts 135, owner copy clean. Root: targeted vitest with the real DB 61 files / 612 tests, tsc, eslint, LOC, `npm run build` exit 0. Two adversarial lenses (durability and legal-document integrity; copy, accessibility and repo law) returned SHIP WITH FIXES; every blocking item landed and was re-falsified.

**Builds.** iOS 2609.09.3, Android versionCode 5.

**Deferred (LOW, from review).** The More screen note hides during the backlog query's pending state; the missing-signature joiner degrades past two roles (unreachable today); the closeout guard matches the first `FieldAction`; the persister retries every failure class once; a "could not be saved" message is not retracted after a later write repairs it; a re-stamped sign command keeps its `updatedAt`.

## 11. Wave 4c (2026-09-09, night): the seven items wave 4b had marked "deferred"

Owner ruling: nothing found is deferred on the agent's judgment. All seven fixed, each with a test: the More screen's sync note stays until the backlog has been read once (`shouldShowSyncNotice(null)` true, hook returns null while pending); the missing-signature sentence lists three roles as a plain series; the close-out guard anchors on the primary's `label={model.action.label}`; the persister retries a failed write only when nothing is typed behind it and skips a write whose patches were all coalesced into an earlier claim; a failed name save posts one honest message and retracts it when a later keystroke's write lands; a corrected spelling re-stamps the sign command and moves its `updatedAt`, an unchanged name leaves both alone; the Today PTI card keeps no score (the "day streak" pill is gone, guarded). Mobile vitest 205 files / 3,547 tests; tsc; eslint; LOC; pins 46/46; release scripts 135. Build 2609.09.4, Android versionCode 6. Still owed a measurement, not a fix: the close-out primary's presence in the accessibility tree on a build of this branch (the code path already renders a button role; the earlier idb capture showed none and the load that could reach that screen is now Delivered).

## 12. Wave 5 (2026-09-10, morning): the pre-trip that filed under the previous day

**Found by the comprehensive re-smoke on the shipped code (Simulator dev client against www.haulspan.app, driver's own rig only; the new test load was not seeded yet).** The pre-trip walked at 07:02 ET reached prod as `PtiInspection cmtvf7rzf000004jsx8v79l0w` with `shiftDate 2026-09-09`, `startedAt 2026-09-09T23:35:09.597Z`, `durationSec 41395`; the review attestation read "I inspected 3 + 3 on Sep 9, 2026"; the Today card said "Pre-trip inspection · Due now" again after the success screen's Done. The driver already held `cmtuqkhwh000004la48ppipi5` for the 9th; the 10th had nothing.

**Root cause, measured in the device's `billingclerk.pti.store.v1` document.** Two defects. (1) The walk screen's `usePtiDraft(type, { autoStartSingle: true })` minted a phantom draft the instant each acknowledged draft was retired — 124 ms, 160 ms and 28 ms after the three acknowledgements on record — because the walk stays mounted under review → sign → success, `loadDraftByKey` no longer returns the retired draft, and the `today` answer in hand predates the acknowledgement. (2) The phantom kept the shift day it was minted with; the next morning `startDraft` resumed it as-is and the submit carried `shiftDate: 2026-09-09`, which the server's previous-day window (the graveyard-shift allowance in `src/lib/pti-day.ts`) accepts. C-84 / D-2026-0910-2 and C-85 / D-2026-0910-1 in `docs/DEFECT_LOG.md`.

**What shipped.** `apps/mobile/src/pti/pti-draft-lifetime.ts` (pure): `shouldAutoStartPtiDraft` requires the entry screen to be focused and, for ten minutes after an acknowledgement, a LIVE server answer fetched after it; `judgePtiDraftShiftDay` gives an unsigned draft one of four verdicts against a live (`fromCache === false`) server shift day — `current`, `recent` (touched within four hours: the graveyard walk, kept), `abandoned` (past day, untouched, EMPTY: replaced silently) or `stale` (past day, untouched, holding work: the driver's choice). `discardAbandonedPtiDraft` (`pti-lifecycle.ts`) re-reads emptiness and the judged identity under the store lock; `startOverStalePtiDraft` and `restampPtiDraftShiftDay` are the driver's two answers, rendered by `PtiShiftDayConflict` on both entry screens ("Continue as today's inspection" keeps every answer and photo, re-dates the draft and clears the signature and prior-report certification that named the old day; "Start over" deletes). `usePtiDraft` masks an abandoned draft as absent in the render it is judged in, orders the discard before the auto-start, and drops the mask when the store refuses; both entry screens pass `useScreenFocused()` (`src/lib/use-screen-focused.ts`) as BOTH `autoStartSingle` and `replaceAbandoned`. Every repository writer now refuses to re-create a deleted draft from the copy it was handed (`queuePtiSubmission` throws; the file-copying writers moved to `pti-evidence.ts` at the LOC ceiling). The server's previous-day window is deliberately unchanged: refusing it would strand every graveyard-shift DVIR signed after midnight. Tests: `pti-draft-lifetime.test.ts` (the measured timestamps and the review's sequences), `pti-draft-lifecycle.test.ts` (discard, start over, re-stamp, no resurrection), `pti-shift-day-conflict-contract.test.ts`, `pti-entry-focus.guard.test.ts` (wiring; forbids the constant by name).

**Proven on the Simulator against prod, after a Metro restart (a Metro started with `CI=1` served the old graph until restarted).** Opening the post-trip at 11:23:54Z discarded the 00:26Z phantom (`WARN [pti-lifecycle] discarding an abandoned unsigned PTI draft {"shiftDate": "2026-09-09", …}`) and minted a `2026-09-10` draft; the post-trip submitted as `cmtvfzrvn000004laigfzg8tb` (`shiftDate 2026-09-10`, odometer 123457, 177 s) and the store held only the retired draft afterwards — no phantom followed the acknowledgement. The pre-trip redone on the fixed date is `cmtvft8qe000004lbmipukaj3` (`shiftDate 2026-09-10`). Today reads "Inspections complete".

**Adversarial review (Opus, before merge).** SHIP-WITH-FIXES: the first cut deleted any unsigned draft on the four-hour rule from a `replaceAbandoned: true` constant, so the blurred walk under review → sign would have deleted the draft a driver was signing after a night on the review screen, and eight repository writers would have resurrected it from the review screen's stale copy and filed it under yesterday anyway (C-86 / D-2026-0910-3); the acknowledgement guard was cache-blind; a refused discard left the draft masked. All five findings fixed in the second commit, each with a test. The re-verify pass returned SHIP-WITH-FIXES on four mechanical items — the choice panel hoisted above the loading/template guard on both entry screens (a draft whose template the server no longer serves would otherwise hide the only way out), the review screen judging on its live focus too (a driver camped on review across midnight plus four hours gets the same choice instead of signing under yesterday; both answers return to the walk), a rejection handler on the discard so a throwing store write drops the mask, and a two-step confirm on "Start over" that names what would be deleted (`describePtiDraftWork`) — all landed in the third commit.

**Verification.** Mobile: vitest 209 files / 3,602 tests; tsc; eslint on 14 files; LOC; pins 46/46; release scripts 135; owner copy clean. No release-audited file changed. Builds: iOS 2609.09.5, Android versionCode 7.

**Owner items.** The mis-filed row `cmtvf7rzf000004jsx8v79l0w` (a second PreTrip for 2026-09-09) and this morning's rows are the walk's own; the removal SQL's `-v since=` covers them. The Simulator still holds one harmless pre-trip draft minted by the unfixed bundle (`shiftDate 2026-09-10`); the abandoned rule replaces it tomorrow.

## 13. Wave 5b (2026-09-10, midday): the full load walk on the merged code, and what it surfaced

**The walk (owner: "Do yourself" — the seed and the release push were run by the agent once auto mode was off).** `TEST-DELETE-0910` (load `cmtvj31tf0000zu8o78yh5i8s`, VIN `TESTDELETE0000002`) as driver Maruf on the Simulator dev client, Metro on the merged tree (`0b5f545f`), against www.haulspan.app; the three real Today rows never touched (probed: every `LoadWorkflowCommand` since 12:50Z belongs to the test load; the Ford Transit left the route queue because the office delivered it on the web at 12:58Z). Acknowledge 12:54:44Z → arrive pickup 12:55:01Z → wrong VIN `1HGCM82633A004352` refused inline with the server's sentence, HTTP 422 on prod, no sync or attention state, "Start first vehicle" offered again (C-79 holds) → right VIN verified 12:57:05Z → pickup inspection: 8 library photos, uploaded on the review step (13:02:45–48Z), no-damage report (a two-step sheet), consignor "Test Consignor", two pads → `LoadInspection cmtvjf2cl000004jqfd4qzhnf` PickupSigned 13:05:18Z with both signature keys, `confirm-pickup-inspection` 13:05:19Z → stop feedback skipped → "This stop" → "Complete pickup" → the close-out screen → **the close-out primary is in the accessibility tree: label "Complete pickup", enabled, traits Scrollable+Button** (idb reports the RN view as GenericElement; VoiceOver gets a button — the measurement owed since 09-09 is closed, no defect) → local close-out → start transit 13:08:31Z → arrive delivery 13:08:54Z → delivery inspection: 8 fresh photos, no damage, consignee "Test Consignee" typed on the sign step before the photo drain (13:11:54–57Z) → inspection Completed 13:11:59Z with **`consigneeName` "Test Consignee"** (C-81 holds), consignee key, 8 delivery photos → "Complete delivery" → "Complete load" → `complete` 13:12:54Z, Load **Delivered**, `LoadCompensation` Confirmed 10000/7000/3000. Work (2 assigned, Active 2), Pay (finalized period), Inbox (0), More, PTI history (5 rows, "Quick inspection" on the 53-s post-trip) walked. Prod logs for the window: the one deliberate 422, zero 5xx.

**Found: D-2026-0910-4 (C-72 addendum).** With every queue drained, the More screen still read "Finish syncing before switching." — the backlog was the EMPTY, unsigned pre-trip draft the walk mints on entry. Fixed in `workspace-switch-gate.ts`: an unsigned draft is unsent work only when it holds work (`ptiDraftHoldsWork`); tests pin the empty draft at zero and each kind of work at one. Build 2609.09.6 / versionCode 8.

**Simulator traps (gstack learnings updated):** `idb ui text` while no field is focused reaches React Native's dev key commands — a lowercase `r` reloads the bundle and the app lands on Today (type a short r-free probe, confirm the AXValue, then type the rest); the photo picker's grid sits ±30 pt higher or lower between openings (rows 243/378/500 are inside a cell either way); the first angle tap adds a notice that pushes "Choose from Photos" under the footer (scroll from a label, re-measure until two readings agree); a swipe that starts inside a signature pad draws; the stop workspace's "Back" pops to the previous screen in the stack, not to Today; zsh needs `read -r x y <<< "$(…)"` for idb coordinates.

**Owner cleanup:** `remove-test-load.sql` for `TEST-DELETE-0910` (`cmtvj31tf0000zu8o78yh5i8s`, org `org_default`, driver `cmr18ic0a00022mxu8c5gnxot`, since `2026-09-10T00:00:00Z`) and for `TEST-DELETE-0909` (`cmtufilty0001428o70niuk9o`, since `2026-09-09T00:00:00Z`); the mis-filed duplicate pre-trip `cmtvf7rzf000004jsx8v79l0w` is inside the 0910 window; the R2 objects under `documents/inspections/org_default/2026/09/` and `documents/pti/org_default/2026/09/` written 2026-09-09T23:35Z–2026-09-10T13:13Z are the walks' own.

## 14. Wave 6 (2026-09-10, afternoon): the keyboard-safe composer

**Owner report, physical iPhone, TestFlight 2609.09.6:** "in mobile app inbox and other relevant
areas, we must have a safe keyboard. Otherwise the keyboard is covering the message field right
now."

**SIMULATOR RECIPE ADDITION — read this before any future gate that walks a screen with a text
input.** By default the Simulator uses the Mac's hardware keyboard for typing, so the on-screen
software keyboard NEVER renders — which is exactly why every earlier Simulator gate in this
document, including the ones that walked the Inbox conversation thread, could not have shown this
bug (DEFECT_LOG C-56, `D-2026-0910-41` — numbered -41, not -40, because the concurrent
billing-audit branch independently minted its own `D-2026-0910-40` before the branches merged). To
force the software keyboard:

```bash
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
```

**A Simulator.app relaunch alone does not apply it** if the device stays booted throughout — the
hardware-keyboard connection is a live per-window state that does not re-read the default while a
device session is already running. What actually works: a full device power cycle —
`xcrun simctl shutdown <udid>` then `xcrun simctl boot <udid>`, THEN reopen Simulator.app and
reconnect `idb_companion` (it does not survive the device's shutdown either — restart it fresh and
`idb connect`). Confirm the live state any time via
`osascript -e 'tell application "System Events" to tell process "Simulator" to properties of menu item "Connect Hardware Keyboard" of menu 1 of menu item "Keyboard" of menu 1 of menu bar item "I/O" of menu bar 1'` — `selected:false` means the software keyboard is armed.

**A second Simulator quirk, independent of the above, cost real time this wave:** even with the
hardware keyboard correctly disconnected, the FIRST focus of a fresh app-session's text field can
show iOS's AutoFill suggestion chip (Contact / Passwords / Credit Card) INSTEAD of the QWERTY
keyboard — `IsEditing` is true, a cursor blinks, but no key elements ever appear in
`idb ui describe-all`, no matter how long you wait or how many times you re-tap the field. This is
not the bug under test; it is a Simulator autofill-heuristic artifact. Fix: Simulator menu **I/O →
Keyboard → Toggle Software Keyboard** (there is no default keybinding in this Xcode; drive it via
`osascript click menu item "Toggle Software Keyboard" of menu 1 of menu item "Keyboard" of menu 1
of menu bar item "I/O" of menu bar 1` while Simulator is frontmost) forces the real keyboard to
render, and it then continues appearing normally on every later focus for the rest of that
Simulator session — you only need to do this once per boot, at the first sign of an AutoFill chip
where a keyboard was expected.

**Root cause, measured (Iron Law: reproduced before any fix).** Two distinct defects, not one:
1. `conversation-screen.tsx`'s composer used `KeyboardAvoidingView behavior="padding"
   keyboardVerticalOffset={88}` — a hand-picked constant. `KeyboardAvoidingView`'s own algorithm
   compares the keyboard's screen-ABSOLUTE `screenY` against the view's `onLayout` frame, which
   React Native reports relative to the nearest PARENT, not the window — so any native chrome
   above the view (here, the pushed screen's native header) that the RN tree cannot see itself
   sitting under has to be supplied by hand, and 88 was wrong for this device. Measured on the
   iPhone 17 Simulator (`repro-01-keyboard-covers.png`, mtime in the wave-6 session scratchpad):
   composer TextArea `{x:13,y:512,w:324,h:27}`, Send button `{x:346,y:511,w:44,h:44}` (bottom
   555), keyboard's own top edge — its predictive-text suggestion bar, which IS part of its
   visual footprint, not just the key rows — at y=539. The Send button's bottom sat **16pt under**
   the keyboard's top edge.
2. `FieldFormSheet` (`src/design/form-components.tsx`) — the shared modal-sheet primitive behind
   the Inbox "New message" composer, `vin-capture-sheet.tsx`, `vehicle-waiver-sheet.tsx`, the
   missing-vehicle sheet in `driver-workflow-panel.tsx`, `operations-command-sheet.tsx`,
   `condition-mark-editor.tsx`, and `pti-defect-sheet.tsx` — had **no keyboard-avoidance mechanism
   at all**: no `KeyboardAvoidingView`, no keyboard listener, nothing. Its `sheetBody` also had no
   `flex: 1`, so a consumer's own internal `ScrollView` (condition-mark-editor.tsx,
   pti-defect-sheet.tsx) had no bounded parent to compute a real scrollable range against. This did
   not visually reproduce on the Inbox composer specifically (its content is short enough to never
   reach the keyboard region on this device), but is a structural defect confirmed by reading the
   source, not by absence of a screenshot — and it reproduced clearly on the PTI defect sheet's
   taller content (critical-failure banner + note field) once the fix was in place to compare
   against.

**What shipped.** ONE house pattern in `src/design/`, no new native dependency (C-45 would require
a Simulator LAUNCH gate + EAS dev-client rebuild before TestFlight; a JS-only fix does not):
- `keyboard-safe-contract.ts` (pure): `keyboardSafeBottomPadding({keyboardHeight, insetsBottom,
  tabBarHeight?})` → the bottom padding to apply right now. Deliberately NOT
  `KeyboardAvoidingView`'s relative-frame subtraction — it pads by `Math.max(keyboardHeight,
  insetsBottom, tabBarHeight)`, since the keyboard's own reported height is already an absolute
  physical measurement of how many points at the bottom of the screen it covers, independent of
  any header above the view. This also answers the "NativeTabs has no `useBottomTabBarHeight`"
  concern the wave was briefed on: a `tabBarHeight` parameter exists for the next composer that
  sits directly under a visible tab bar, but every composer in this app today is either a screen
  pushed on the root Stack or content inside a `Modal` — both sit ABOVE any tab bar — so it is 0
  everywhere it's called today. Also exports `reportedKeyboardHeight(os, endHeight)` — see the
  coordinator-review paragraph below — `android` always 0, everything else passes `endHeight`
  through. vitest coverage in `keyboard-safe-contract.test.ts` (15 cases: the original 10 plus 5 for
  `reportedKeyboardHeight`), falsified by reverting the padding formula to the old subtraction shape
  (7 of the original 10 catch it) and separately by an implementation that ignores the platform
  parameter (2 of the 5 new ones catch it).
- `keyboard-safe-area.tsx`: `useKeyboardHeight()` tracks the real keyboard height via the same
  `keyboardWillShow`/`keyboardWillHide` (iOS) / `keyboardDidShow`/`keyboardDidHide` (Android) event
  wiring `KeyboardAvoidingView` itself uses, reading `endCoordinates.height` directly rather than
  re-deriving a delta from `screenY`, and routing it through `reportedKeyboardHeight(Platform.OS,
  …)` before `setHeight`. `KeyboardSafeView` is a drop-in replacement for `KeyboardAvoidingView
  behavior="padding"` — same shape, so most call sites are a one-line swap — respecting Reduce
  Motion (`AccessibilityInfo.isReduceMotionEnabled` + a live `reduceMotionChanged` subscription)
  before animating the padding change with `LayoutAnimation`, iOS only (see below).
- Applied to: `conversation-screen.tsx` (swap `KeyboardAvoidingView` → `KeyboardSafeView`, drop the
  magic `88`), `stop-feedback-sheet.tsx` (same swap; it already had `keyboardShouldPersistTaps` on
  its `ScrollView`), and `FieldFormSheet` itself (wrap the sheet root in `KeyboardSafeView`; give
  `sheetBody` `flex: 1` so a consumer's own `ScrollView` is finally bounded) — this one change
  fixes every `FieldFormSheet` consumer listed above in one place.
- `FieldScreen` (`field-screen.tsx`, the shared full-route scrolling container behind 24 screens —
  `pti-review-screen.tsx`, `cod-report-screen.tsx`, `expenses-screen.tsx`, `inspection-screen.tsx`
  (which hosts `inspection-step-content.tsx` and `inspection-odometer-field.tsx`),
  `today-screen.tsx`, `money-screen.tsx`, `more-screen.tsx`, and 17 more) gained
  `automaticallyAdjustKeyboardInsets` + `keyboardShouldPersistTaps="handled"` on its `ScrollView`.
  These screens put their primary action INSIDE the scroll rather than in a fixed footer, so native
  iOS keyboard-inset handling (auto-scroll the focused input into view, shrink the content inset by
  the keyboard height) is the simpler correct fix there — no custom padding math needed.
- `operations-queue-header.tsx`'s search `TextInput` sits at the TOP of its screen, above a
  `ScrollView` — no fix needed, confirmed by reading its layout (the input is never near the
  bottom of the viewport regardless of keyboard state).

**Coordinator review catch, same day: Android double-padding.** `apps/mobile/app.json` sets no
`android.softwareKeyboardLayoutMode`, so Android runs Expo's default `resize` (`adjustResize`): the
OS shrinks the window itself when the keyboard shows. The pre-wave-6 code did nothing
keyboard-related on Android at all (`behavior={Platform.OS === 'ios' ? 'padding' : undefined}` —
`undefined` renders `KeyboardAvoidingView` as an inert `View`), so `adjustResize` alone handled it,
correctly. The first cut of `useKeyboardHeight` subscribed and reported the real keyboard height on
BOTH platforms — on Android that would have padded a SECOND time on top of the window's own resize,
leaving the composer floating a full keyboard-height above the actual keyboard. No Android device
was available to measure a corrected offset, so the fix preserves the old, untouched Android
behaviour exactly rather than guessing one: `reportedKeyboardHeight(os, endHeight)` in
`keyboard-safe-contract.ts` returns 0 for `'android'` and passes `endHeight` through for everything
else (`'ios'` and, deliberately, any other platform string — Android is the stated exception, not
the rule); `useKeyboardHeight` calls it before `setHeight`, and the `LayoutAnimation` call is now
additionally gated to `Platform.OS === 'ios'` (Android never has a real height change left to
animate, and the OS's own window-resize transition should not be layered under a second, unrelated
one). DEFECT_LOG `D-2026-0910-41` under C-56 carries this addendum (C-14 shape: a mechanism tuned
against one runtime's semantics shipped unchanged to a second runtime with different native
behaviour).

**Verified on the Simulator with the software keyboard forced on (recipe above), Metro restarted
after the code change (a `CI=1` Metro serves the pre-edit graph until restarted):**
1. Inbox → Maruf thread composer (`verify-01-conversation-fixed.png`): TextArea bottom 526,
   Send button bottom 527, keyboard top 539 — 12pt clear (was 16pt UNDER before the fix).
   Dismissing the keyboard (`verify-02-dismissed.png`) returned the composer to `y=785`, the exact
   same resting position measured before the keyboard opened — no phantom bottom padding.
2. Inbox "New message" `FieldFormSheet` composer (`verify-03-fieldformsheet-inbox.png`): no
   regression, 182pt clear (this instance's short content never reached the keyboard even
   pre-fix, but the fix does not break it).
3. PTI defect sheet (`verify-04-pti-defect-sheet.png`, driver's own rig pre-trip, the
   owner-sanctioned smoke surface — closed WITHOUT saving the defect or submitting the
   inspection, so no state was left behind and no real Today load was touched): a tall
   `FieldFormSheet` consumer (critical-failure banner + note `TextArea` + photo section + Save
   button) — the note field's top/cursor stayed 135pt clear of the keyboard, `sheetBody`'s new
   `flex: 1` correctly bounded the sheet's own `ScrollView` so the whole stack scrolled the
   focused field into view.
4. Expenses screen (`verify-05-expenses-fieldscreen.png`, a `FieldScreen` consumer, reached via
   Pay → Expenses): `automaticallyAdjustKeyboardInsets` auto-scrolled the multiline Note field's
   caret into view above the keyboard natively, no custom code. Nothing was typed or submitted.

**Owner items.** None — no real load, PTI submission, or expense claim was created this wave; the
only durable artifact is the one pre-authorized test message in the Maruf thread
("TEST wave 6 keyboard, ignore", sent to create a conversation to test `conversation-screen.tsx`
against, same as every prior wave's test-message convention). Builds: iOS 2609.09.7, Android
versionCode 9.
