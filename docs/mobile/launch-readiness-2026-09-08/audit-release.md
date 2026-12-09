HAULSPAN MOBILE — RELEASE-READINESS AUDIT
Repo: /Users/usaid/Developer/BillingClerk  |  App: apps/mobile
Tree frozen at commit 754df038340455eee7d1245b77939a2fd89a89ae (main)
Audit performed: 2026-09-08, read-only.

============================================================
HEADLINE
============================================================
main and origin/release/mobile-pti-push-20260812 are the SAME commit
(754df038...) right now — there is no branch drift. The three read-only gates
that were run (verify:ios:pins, check:loc, check:brand-tokens) all pass
cleanly. The single biggest release-readiness risk is that the Release build's
API origin is still hard-pinned to the retired host
https://billing-clerk.vercel.app in three separate places, and moving it to
https://www.haulspan.app is a real, multi-file, human-reviewed migration, not
a config edit — see Finding 1.

============================================================
P0 — BLOCKS APP STORE LAUNCH OR BREAKS USERS
============================================================

P0-1. Release builds are hard-pinned to the retired host, and removing the
alias bricks every shipped build.
  - apps/mobile/app.json:11 `"releaseApiOrigin": "https://billing-clerk.vercel.app"`
  - apps/mobile/src/lib/api-origin.ts:1-2
    `export const APPROVED_RELEASE_API_ORIGIN = 'https://billing-clerk.vercel.app';`
  - apps/mobile/src/lib/api-origin.ts:44-56 `resolveApiOrigin()` throws
    "Release API origin does not match the approved production origin." unless
    the signed config's origin is byte-equal to `APPROVED_RELEASE_API_ORIGIN`.
  - apps/mobile/scripts/verify-ios-source-provenance.mjs:262-271 — the
    source-provenance gate independently re-checks that
    `APPROVED_RELEASE_API_ORIGIN` literally equals `'https://billing-clerk.vercel.app'`
    and fails the build otherwise.
  - apps/mobile/scripts/verify-ios-origin.mjs:21
    `export const APPROVED_API_ORIGIN = 'https://billing-clerk.vercel.app';` —
    a THIRD, independent copy, used post-build to decompile the Hermes
    bytecode string table of the compiled `.app`/IPA and assert the baked-in
    origin literal matches (defense against a decoyed artifact).
  Answer to "does a Release build talk to the retired host": YES, unconditionally.
  Answer to "what breaks if the alias is removed": every network call from a
  released build (auth, session, sync, photo/damage upload, sign) targets
  `https://billing-clerk.vercel.app`. If that alias is ever decommissioned,
  every installed Release/TestFlight/App Store build goes dark — the auth
  client's `baseURL` is this literal, and `resolveApiOrigin` will keep
  returning it (or throw) since the value in app.json is also this literal;
  there is no fallback. This is a live single point of failure independent of
  what the audit brief already knows about the alias still being trusted.
  Exact edit set required to move to https://www.haulspan.app (do NOT perform):
    1. apps/mobile/app.json:11 — change `extra.releaseApiOrigin`.
    2. apps/mobile/src/lib/api-origin.ts:2 — change `APPROVED_RELEASE_API_ORIGIN`.
    3. apps/mobile/scripts/verify-ios-source-provenance.mjs:265 — change the
       literal the AST check enforces (`validateApiOriginReleaseAuthority`).
    4. apps/mobile/scripts/verify-ios-origin.mjs:21 — change
       `APPROVED_API_ORIGIN` (the post-build Hermes string-table check).
    5. Re-derive the 11-source SHA-256 pin via
       `scripts/derive-release-source-digest.mjs` (api-origin.ts content
       changed, and it is one of the 11 hashed sources per
       verify-ios-source-provenance.mjs:534-550) and update
       `APPROVED_RELEASE_SOURCE_SHA256` in verify-ios-source-provenance.mjs:139-140
       and `app.json`'s `extra.releaseOriginSourceSha256` (app.json:12) to match.
    6. Append a new dated entry to docs/mobile/RELEASE_SOURCE_PIN_LOG.md
       describing exactly what was reviewed and why (mandatory per the file's
       own header and every historical entry — "Append a new entry here, not
       in the script").
    7. Update the ~10 test fixtures across scripts/*.test.mjs and
       src/lib/api-origin.test.ts / src/brand/identity.test.ts that hardcode
       the literal `https://billing-clerk.vercel.app` (found at: 
       build-ios-device-release-contract.test.mjs:69,
       build-ios-device-release.test.mjs:239, verify-ios-auth.test.mjs:388,412,
       verify-ios-origin.test.mjs:309, verify-ios-network-source-contract.test.mjs:92,195,
       verify-ios-source-provenance.test.mjs:392, verify-ios-release.test.mjs:117,154,191,229,271,
       src/brand/identity.test.ts:65, src/lib/api-origin.test.ts:40,43) so tests
       assert against the new origin (or continue exercising validation logic
       generically — needs a human decision, not scripted).
    8. Bump `ios.buildNumber` (app.json:20) per the project's own
       convention — every prior re-pin in RELEASE_SOURCE_PIN_LOG.md ships with
       a build-number bump.
    9. Confirm https://www.haulspan.app is in the web app's
       `BETTER_AUTH_TRUSTED_ORIGINS` (context says it is the new canonical
       domain; verify it is not *only* the apex/alias) and decide whether
       `billing-clerk.vercel.app` must stay listed there for old installed
       builds that have not yet re-pinned (it will, until every prior
       TestFlight/App Store build still in the wild is superseded).
    10. Re-run `npm run verify:ios:pins`, `npm run check:loc`,
        `npm run check:brand-tokens`, then the full `verify:ios:release` /
        `build:ios:device-release` device gate against a real signed archive
        before this is trusted.
  This is a substantial, deliberately-friction-heavy migration by design (the
  whole point of the pin system) — not a quick fix.

P0-2. eas.json has no Android submit configuration.
  - apps/mobile/eas.json:1-19 — `submit.production` contains only
    `ios.ascAppId` (line 17-18: actually see eas.json content, the "android"
    key at line 17 is the BUILD profile's `buildType: "apk"`, not a submit
    block). There is no `submit.production.android` block at all (no
    `serviceAccountKeyPath`, no `track`). `eas submit -p android` cannot run
    against this config today. No `google-services.json` was found in the
    repo. If Android Play Store submission is in scope for this release, this
    blocks it outright until a service account key and track are configured.

============================================================
P1 — SHOULD FIX BEFORE / SHORTLY AFTER LAUNCH
============================================================

P1-1. Release APK (Haulspan-release.apk, built locally, sitting untracked in
apps/mobile/) carries two permissions that don't map to any obvious feature
and are Play Console review flags:
  - `android.permission.SYSTEM_ALERT_WINDOW` ("draw over other apps" — a
    restricted permission requiring special declaration in Play Console).
  - `android.permission.DUMP` (a signature|privileged-level permission
    normally only usable by system apps; harmless if unused but unusual to
    ship and worth tracing to source).
  Measured directly from the compiled manifest: `unzip -p "Haulspan-release.apk"
  AndroidManifest.xml`, decoded as UTF-16LE, cross-referenced against
  app.json's declared `android.permissions` list (app.json:39-47), which does
  NOT list either of these — they were merged in by a dependency's own
  AndroidManifest.xml (not identified further within budget). Recommend
  tracing the contributing package and stripping via manifest-merger
  `tools:node="remove"` before Play submission, or justifying them in the
  Play Console permissions declaration form. (For contrast, `POST_NOTIFICATIONS`
  and `ACCESS_NETWORK_STATE`/`ACCESS_WIFI_STATE`/`WAKE_LOCK`/`READ_APP_BADGE`/
  `USE_BIOMETRIC`/`USE_FINGERPRINT`/`BIND_JOB_SERVICE` are all expected,
  library-contributed permissions for expo-notifications and are fine.)

P1-2. docs/mobile/HAULSPAN_MOBILE_ROLLOUT.md is materially stale about the
current state of `main`.
  - docs/mobile/HAULSPAN_MOBILE_ROLLOUT.md:26-29 states: "`main` lacks the
    mobile release lineage... it has `enablePushNotifications: false`, no
    `ios.buildNumber`, no EAS project id, no release provenance pin..." — this
    is false for the current tree: app.json:8 has
    `"enablePushNotifications": true`, app.json:20 has `ios.buildNumber`, 
    app.json:16-18 has an EAS `projectId`, and app.json:12 has
    `releaseOriginSourceSha256`. The mobile lineage has since been merged into
    `main` (confirmed: main and origin/release/mobile-pti-push-20260812 are
    now literally the same commit, 754df038...). Anyone reading this doc today
    would draw the wrong conclusion about which branch is safe to build from.

P1-3. apps/mobile/README.md is stale in multiple, specific ways (item 9 detail
below) — a new contributor or reviewer reading it gets the wrong picture of
where the app is.

P1-4. 20 of the app's Expo-SDK-57 packages are behind the SDK's expected patch
versions (measured via `npx expo-doctor`, both failing checks reproduced
verbatim):
  - `expo` 57.0.14 found vs 57.0.20 expected; `react-native` 0.86.2 vs 0.86.3;
    plus `@expo/ui`, `expo-camera`, `expo-constants`, `expo-file-system`,
    `expo-font`, `expo-haptics`, `expo-image`, `expo-image-manipulator`,
    `expo-image-picker`, `expo-linking`, `expo-location`, `expo-notifications`,
    `expo-router`, `expo-secure-store`, `expo-splash-screen`, `expo-sqlite`,
    `expo-system-ui`, `eslint-config-expo` — all behind by one to a few patch
    versions. None are major-version drift (still SDK 57), so this is not an
    immediate build-breaker, but EAS Build / App Store review sometimes trips
    over stale native modules, and it's trivial technical debt to let compound.
    Recommend `npx expo install --check` before the next release cut.
  - The other expo-doctor failure (Metro `resolver.disableHierarchicalLookup`
    mismatch) is a deliberate, documented override —
    apps/mobile/metro.config.js:14-16 explicitly sets it `true` with a comment
    explaining it's required so Metro can see the shared portable TMA core
    outside the app root. This is a false positive, not a defect.

P1-5. Last confirmed TestFlight build number in the docs/git trail is
`2608.17.1` (docs/mobile/RELEASE_SOURCE_PIN_LOG.md:882, referenced as "the
owner's TestFlight 2608.17.1 report"); subsequent builds 2608.19.1–2608.19.4
are documented in docs/DEFECT_LOG.md (lines 3822, 3858, 3861, 3901, 3904) as
built through the **ad-hoc device-release gate**, which the README explicitly
says produces "an ad-hoc device artifact... without becoming an App Store or
TestFlight build" (apps/mobile/README.md, Verification section). The current
app.json buildNumber is `2608.19.6` (bumped in commit b827ea1d, 2026-09-04).
No document in the tree confirms builds 2608.19.5 or 2608.19.6 were ever
uploaded to TestFlight/App Store Connect. If a release is imminent, verify
current App Store Connect build status directly (this audit could not check
network/ASC) rather than assuming the newest local buildNumber has been
submitted anywhere.

P1-6. PrivacyInfo.xcprivacy declares zero collected data types.
  - ios/Haulspan/PrivacyInfo.xcprivacy:26-27 `NSPrivacyCollectedDataTypes: []`
    while the app collects precise/coarse location
    (NSLocationWhenInUseUsageDescription, app.json:24-25), camera/photo
    evidence, and push tokens. This file is Expo-autolinking-generated (it's
    inside the gitignored, regenerated `ios/` tree — confirmed
    `apps/mobile/.gitignore:45-46` ignores `/ios` and `/android`) and mainly
    covers "required-reason API" usage by linked native SDKs (file
    timestamp/UserDefaults/boot-time reason codes present at lines 8-24, all
    legitimate). It is NOT necessarily the source of truth for the separate
    App Store Connect "App Privacy" nutrition-label questionnaire, which is
    filled out independently at submission time — but this is a common
    mismatch point during review. Recommend explicitly cross-checking the ASC
    privacy questionnaire (location, photos, push token/device identifiers)
    against actual data flows before submission, since nothing in this repo
    enforces that match.

============================================================
P2 — LOWER PRIORITY / CLEANUP
============================================================

P2-1. Two Expo-template placeholder assets are still present and one is a
byte-identical duplicate, though neither is wired into app.json:
  - apps/mobile/assets/images/splash-icon.png (228x213) and
    apps/mobile/assets/images/expo-logo.png (228x213) are byte-identical
    (sha256 `27b060a7...ecb5c5c` for both). Both, plus
    `expo-badge.png`/`expo-badge-white.png`/`react-logo*.png`/
    `tutorial-web.png`, are classic `create-expo-app` template scaffolding
    left over from Aug 17 initial scaffold. Grepping src/, app.json for these
    filenames returned no references — they appear to be dead weight, not
    shipped-but-wrong branding. Safe to delete, no functional risk found.
  - apps/mobile/assets/images/favicon.png is 48x48 and looks like the Expo
    template default; it IS referenced (app.json:31 `web.favicon`), but this
    only matters if the `web.output: "static"` export is ever actually
    deployed publicly — low priority for a native-first app, worth a real
    Haulspan favicon if/when the web export ships.
  - The actual app icon (assets/images/icon.png, 1024x1024, sha256
    `e2cab6ed...`) is a unique, custom asset — not a template default — and
    the adaptive icon layers (android-icon-foreground/background/monochrome,
    all 432x432) are also custom and correctly sized. Splash mark
    (splash-mark.png, 480x120, referenced app.json:66-73 imageWidth 160) is
    also custom. No placeholder-icon risk for what actually ships.

P2-2. Two large `.apk` build artifacts (~189 MB each) sit untracked at the
root of apps/mobile/ (`Haulspan-release 1.2.apk`, `Haulspan-release.apk`).
They are correctly gitignored (`.gitignore:15` `*.apk`) so this is not a repo
hygiene defect, just local disk clutter — noting only because one of them was
used for the P1-1 permission measurement above.

P2-3. `owner: "mytrux"` in app.json:76 is an unexplained EAS account/org name
that doesn't match "Haulspan" or "BillingClerk" branding. Per the audit brief,
technical identifiers are allowed to stay; flagging only so it's a known,
intentional value and not a stray leftover from a different project.

P2-4. android.versionCode is `1` and iOS buildNumber is a totally different
numbering scheme (`2608.19.6`, apparently a date-coded scheme —
`26` `08` `.19.6` looks like a homegrown YYMM.DD-ish or incrementing scheme
per the DEFECT_LOG's build-number history). This divergence is fine
independently (Apple and Google numbering are unrelated by design) but note
it for whoever owns release engineering, since it means "build 2608.19.6"
carries no Android-side meaning.

============================================================
DETAIL BY AUDIT ITEM
============================================================

1. API origin + auth — see P0-1 above for the full origin picture. Deep-link/
   OAuth: apps/mobile/src/lib/auth-client.ts:33-34 sets
   `scheme: 'billingclerk'` and `storagePrefix: 'billingclerk'`, matching
   app.json:9 `"scheme": "billingclerk"`. Trusted origins on the web side
   (src/lib/auth-trusted-origins.ts:23) explicitly whitelist
   `billingclerk://` and `billingclerk://*` for the native deep link callback,
   consistent with the scheme. No mismatch found between mobile scheme and
   server-side trusted-origin allowlist.

2. Versions — app.json: `version: "1.0.0"` (app.json:5), `ios.buildNumber:
   "2608.19.6"` (app.json:20), `android.versionCode: 1` (app.json:42),
   `android.package: "com.haulspan.android"` (app.json:41), `ios.
   bundleIdentifier: "com.billingclerk.ios"` (app.json:19). package.json
   version `1.0.0` matches app.json. android/app/build.gradle:92-96 confirms
   `applicationId 'com.haulspan.android'`, `versionCode 1`,
   `versionName "1.0.0"` — all consistent with app.json. Last confirmed
   TestFlight build: `2608.17.1` (see P1-5); everything from 2608.19.1 onward
   is documented only as ad-hoc device-gate output, not confirmed
   TestFlight/App Store.

3. Assets — see P2-1 for full detail. Summary: production icon/splash/
   adaptive-icon assets are custom and correctly sized (icon 1024x1024,
   adaptive icon layers 432x432, splash-mark 480x120); several unused
   `create-expo-app` template leftovers remain in assets/images/ (dead code,
   not shipped-but-wrong); the web favicon looks like an un-rebranded
   template default but only matters if the static web export is ever
   deployed.

4. Permissions/plist — iOS Info.plist strings (app.json:21-25):
   `NSCameraUsageDescription`, `NSLocationWhenInUseUsageDescription`,
   `NSPhotoLibraryUsageDescription` are all present and describe actual
   features (vehicle evidence capture, driver check-in location, photo
   fallback). No `NSMicrophoneUsageDescription` — correctly absent, since
   `expo-image-picker`'s plugin config explicitly sets
   `microphonePermission: false` (app.json:57-60) and no mic-using module is
   in package.json. Android permissions declared in app.json:39-47 (CAMERA,
   ACCESS_FINE/COARSE_LOCATION, READ_EXTERNAL_STORAGE, READ_MEDIA_IMAGES,
   RECEIVE_BOOT_COMPLETED, VIBRATE) are all justified by real features; the
   generated android/app/src/main/AndroidManifest.xml additionally has
   RECORD_AUDIO explicitly removed (`tools:node="remove"`, line 9) confirming
   the no-microphone intent was enforced end-to-end. The actually-compiled
   release APK carries additional library-contributed permissions not listed
   in app.json — see P1-1 for the two that need justification
   (SYSTEM_ALERT_WINDOW, DUMP) and the list of expected ones that are fine.

5. Notifications — `Notifications.setNotificationHandler(...)` IS installed,
   at module scope in apps/mobile/src/components/mobile-device-registrar.tsx:12-14,
   using `foregroundNotificationBehavior` from
   apps/mobile/src/lib/notification-config.ts:14-19
   (`shouldShowBanner/List/PlaySound: true, shouldSetBadge: false`). This
   matches the fix described in DEFECT_LOG D-2026-0812-13 ("`expo-notifications`
   receives foreground notifications but presents nothing unless the app
   installs a notification handler") — the handler is present and wired, not
   just documented as fixed. Push token registration
   (mobile-device-registrar.tsx:17-45) registers on mount, on push-token
   rotation (`addPushTokenListener`), and on app-foreground
   (`AppState` 'active'), calling `registerCurrentNotificationState` from
   src/lib/notification-registration.ts. Notification-response handling
   (cold start + live) routes via `createNotificationResponseConsumer` into
   `router.push`. iOS entitlements
   (ios/Haulspan/Haulspan.entitlements) currently show
   `aps-environment: development` on disk — this is expected and NOT a
   defect: the `ios/` directory is gitignored and regenerated by
   `expo prebuild --clean` on every invocation (confirmed via
   apps/mobile/.gitignore:45), and the dedicated release-testing/App-Store
   signing gates (scripts/verify-ios-signing-policy.mjs:427,444) explicitly
   require and check for `aps-environment: production` on the actual signed
   release artifact, separately from whatever a plain local `expo prebuild`
   leaves on disk for simulator/dev-client use.

6. Scripts and gates — ran the three explicitly-safe, read-only gates from
   apps/mobile/:
     - `npm run verify:ios:pins` → PASSED, 46/46 tests, 4 suites (network
       source contract, callback scheme/device identity, signing entitlement/
       provisioning evidence, source provenance) — 976ms total.
     - `npm run check:loc` → PASSED: "Mobile LOC gate passed for 447 files
       (max 600)."
     - `npm run check:brand-tokens` → PASSED: "Verified
       apps/mobile/src/design/generated/brand-tokens.ts matches the web brand
       tokens."
   `verify:ios:release` (scripts/verify-ios-release.mjs) is a post-build
   preflight that takes a compiled `.app`/IPA path plus a distribution mode
   (development/release-testing/app-store) and (a) checks the Hermes-compiled
   bytecode string table for the approved API origin literal
   (verify-ios-origin.mjs), (b) verifies code signature/entitlements/
   provisioning profile (verify-ios-signing.mjs), and (c) spawns a child
   process that replays a LIVE native Google sign-in +
   `/api/auth/expo-authorization-proxy` round trip against the real backend
   (verify-ios-auth-worker.mjs) — this needs an actual built artifact and
   live network, so it was correctly NOT run. `build:ios:device-release`
   (scripts/build-ios-device-release.sh → .mjs) runs a full
   `expo prebuild --clean` → xcodebuild archive → release-testing export →
   verifier pipeline pinned to a specific Apple team (`N96KGK7V29`) and
   physical iPhone UDID — mutating/signing, correctly not run.

7. Store readiness — eas.json `submit.production.ios.ascAppId: "6800949773"`
   present; NO `submit.production.android` block exists at all (P0-2). EAS
   `projectId` `0eee2070-4d32-4f49-9b54-ad636b1f4054` is set in app.json:17.
   `owner: "mytrux"` (app.json:76, see P2-3). PrivacyInfo.xcprivacy exists at
   ios/Haulspan/PrivacyInfo.xcprivacy (see P1-6 for its content and caveat).
   Given the SDK surface (expo-camera, expo-location, expo-notifications,
   expo-sqlite, expo-image-picker), the App Store Connect / Play Console
   privacy questionnaires will need to declare: precise location (optional,
   when-in-use), photos/camera media, and push/device identifiers at minimum
   — none of this is enforced by anything in the repo, it's a manual
   submission-time step.

8. Branch drift — `git rev-parse origin/release/mobile-pti-push-20260812`,
   `git rev-parse main`, and `git rev-parse HEAD` all return the identical
   commit `754df038340455eee7d1245b77939a2fd89a89ae`. `git log --oneline
   origin/release/mobile-pti-push-20260812..main -- apps/mobile` and the
   reverse both return zero commits; `git diff --stat` between the two refs
   for apps/mobile is empty. Conclusion: there is currently NO branch drift —
   main and the release branch are the same commit, so main is trivially a
   "superset" (they're equal). Caveat: this reflects the locally cached
   `origin/*` remote-tracking ref; a live `git fetch` could not be performed
   in this sandbox (no git credentials configured — `fatal: could not read
   Username for 'https://github.com'`), so if origin has moved since this ref
   was last fetched, that would not be visible here.

9. README/docs staleness — apps/mobile/README.md stale statements, verbatim:
     - Title: "# Billing Clerk for iOS" — public brand is "Haulspan" per
       AGENTS.md and app.json `name: "Haulspan"`.
     - "Billing Clerk's native iOS app is an Expo/React Native client for the
       existing multi-tenant Billing Clerk backend." — same stale brand name,
       twice in one sentence.
     - "The current frontend is a transitional Phase 1 shell." and "will be
       replaced only after the complete Driver Today, Loads, Load Details, and
       Vehicle Inspection screens pass the Phase 2 visual gate." — the repo
       has since shipped trip command center (commit 2a834527 "feat: ship trip
       command center (#422)"), tenant-safe driver workspaces (94f160d4), and
       Android build support (4ec7848a) — well past a "Phase 1 shell" by the
       tree's own commit history.
     - "Phase 1 exposes only Today/Overview, Loads, and More. Money, Team,
       Inbox, Earnings, Compliance, Reports, Payments, Settlements, and other
       role products remain hidden until their real APIs and workflows
       exist." — needs re-verification against current navigation; given the
       Phase 1/Phase 2 framing itself is stale, this list is very likely
       stale too (not independently re-audited screen-by-screen within
       budget).
     - "Copy `.env.example` to `.env.local` and set the API origin to the
       HTTPS Billing Clerk deployment." — brand name stale; also doesn't
       mention the 2026-09-07 domain cutover to haulspan.app at all.
   Also see P1-2: docs/mobile/HAULSPAN_MOBILE_ROLLOUT.md:26-29 makes claims
   about `main` that are now factually false (see detail above) — this is a
   more actionable staleness finding than the README because it could
   mislead a branching decision, not just read as dated prose.

10. Dependency risk — `npx expo-doctor` ran successfully (network access
    available for this one check), 19/21 checks passed, 2 failed:
    (a) Metro config `resolver.disableHierarchicalLookup` mismatch — false
    positive, deliberately set for the monorepo (metro.config.js:14-16,
    documented); (b) 20 packages behind their SDK-57-expected patch versions
    (full table in P1-4) — `expo` 57.0.14 vs 57.0.20 expected is the headline
    one. No major-version/SDK mismatches detected. Recommend `npx expo install
    --check` as routine pre-release hygiene.

============================================================
BUDGET NOTE
============================================================
Used roughly 45 of the ~60 allotted tool calls. Not independently re-walked:
every screen listed in README's "Current product boundary" section against
actual navigation code (flagged as likely-stale by inference, not verified
line-by-line); the exact dependency contributing SYSTEM_ALERT_WINDOW/DUMP to
the Android manifest (would need `./gradlew :app:processReleaseManifest` with
merger report, or per-dependency manifest inspection under node_modules,
which was out of scope for the remaining budget); and live App Store
Connect / Google Play Console state (no network credentials for those
consoles in this sandbox).
