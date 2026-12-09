# Release-source digest — re-pin log

`apps/mobile/scripts/verify-ios-source-provenance.mjs` pins a SHA-256 over eleven
network- and auth-critical mobile sources. Changing any of them requires a human
review and a new digest, and each re-pin records what was reviewed and why.

That log used to accumulate inside the script itself. It reached 115 lines across
ten entries and pushed the file to 620 lines, over this repository's 600-line
ceiling — inside the very change that repaired the LOC gate. The entries are
reproduced here verbatim; nothing is summarised, because they are the audit trail
for every source change that has ever touched the release network path.

**Append a new entry here, not in the script.**

```
// Retired from the script 2026-08-19 (LOC ceiling, 607 > 600 — caught by the
// EAS builder's own check:loc, build e979218c). Reproduced verbatim:
//
// Previous pin: 2026-08-16, the Electric Blue redesign (waves 1-4). ONE audited
// file moved: `src/screens/guided-inspection-camera-screen.tsx` — and the
// change is purely presentational: four Pressable→FieldPressable conversions
// whose handlers, disabled predicates, and accessibility props are
// byte-identical, plus the flash toggle re-tinted from the light-canvas action
// colour to the instrument tone (a CTA-law fix; the SymbolView tint follows
// it). No fetch is added, removed or reordered anywhere; `transport.ts`,
// `api.ts`, `auth-client.ts`, `api-origin.ts`, `auth-contract.ts`,
// `app-provider.tsx`, and the runtime-mode files are byte-identical to
// 6279cc2, confirmed by `git diff --name-only`; the network-source contract
// still counts SIX reviewed calls, and every AST contract subtest passed with
// only the SHA row moving. Diff read hunk-by-hunk by the orchestrator, and
// independently swept by the Opus adversarial review (lens 5: clean). Full
// review: docs/mobile/RELEASE_SOURCE_PIN_LOG.md, 2026-08-16 (Electric Blue).
// Hash derived on this tree by scripts/derive-release-source-digest.mjs, never
// copied from a guard failure.
```

> **Correction, 2026-08-14.** The 2026-08-14 entry originally described the non-`deleteDamage`
> deltas as "four inline `Content-Type` headers and one JSON body folded back onto the reviewed
> `apiRequest` wrapper." That mechanism was inferred from a grep of added/removed lines rather
> than read from the diff, and it is wrong: those four `apiRequest` call sites were **deleted
> outright** from `app-provider.tsx`, along with the `apiRequest` import. The audited conclusion
> is unchanged — surface was removed, not added — but a review record that states an unverified
> mechanism is exactly the proxy-signal-as-proof failure (C-31) this log exists to prevent, and
> it is the one document a future reviewer is entitled to trust literally. Found by an
> independent Fable 5 gatekeeper pass, not by the author.

---

```
// Intentional source changes require a review and digest update.
//
// Re-pinned 2026-07-30 after the Phase 7 slice-1 LOC split (d0538d2) extracted
// `use-camera-zoom.ts` and `guided-inspection-camera-fallbacks.tsx` out of
// `guided-inspection-camera-screen.tsx` without re-reviewing this digest. That
// merged with `--admin` while CI had no runner, so nothing caught the drift.
//
// Reviewed before re-pinning: the split changed NO auth, network, origin, or
// credential line (`git diff 857ce1d d0538d2` on the camera screen yields zero
// matches for fetch/http/url/origin/token/auth/api), the extracted modules
// contain no network or auth code at all, every semantic validator in
// `reviewReleaseOriginSources` still passes, and `networkRequestCount` is
// unchanged at 5. This is a pure extraction, which is exactly the case the
// digest is designed to let through AFTER review rather than silently.
// Re-pinned 2026-07-30 for the offline-recovery fixes, including the request
// deadline that stops a cold offline launch hanging on the splash screen.
// Reviewed before re-pinning (C-13):
//   - `api.ts` — the reviewed `const response = await fetch(url, init)` call is
//     UNCHANGED. The network-source contract pins its exact shape (one call in
//     apiRequest, directly awaited, options of exactly ...init/credentials/
//     redirect/headers), and three attempts to add the timeout inside it were
//     correctly rejected by the gate. The deadline lives in a WRAPPER,
//     `apiRequestWithDeadline`, which passes an AbortSignal through `init`.
//   - `auth-client.ts` — reverted to its reviewed form. Injecting a custom
//     fetch there was rejected as an unreviewed network primitive; the session
//     deadline moved to `app-provider.tsx` instead.
//   - `app-provider.tsx` — adds a bounded wait on the pending session.
// No change to any URL, origin, credential, cookie, or header line. All
// semantic validators pass; `networkRequestCount` unchanged at 5. Hash
// re-derived by running the validators, never copied from a failure message.
// Re-pinned 2026-07-30 for the networkMode root-cause fix. Reviewed (C-13):
// `app-provider.tsx` adds `queriesSettled` (reads `fetchStatus`, no network)
// and threads it into `isReady`. The reviewed fetch call, `api.ts`, and
// `auth-client.ts` are all UNCHANGED. All semantic validators pass;
// networkRequestCount unchanged at 5. Hash re-derived by running the
// validators, never copied from a failure message.
// Re-pinned 2026-07-30 for the two "renders then stops" fixes. Reviewed (C-13):
// `app-provider.tsx` extracts readiness to the pure `isCoreWorkspaceReady`,
// latches readiness per signed-in actor, and routes the drivers query through
// `apiRequestWithDeadline` (bounding the one network wait that was still
// unbounded). No URL, origin, credential, cookie, or header line changed; the
// single reviewed fetch call in `api.ts` and all of `auth-client.ts` are
// untouched. All semantic validators pass; networkRequestCount unchanged at 5.
// Hash re-derived by running the validators, never copied from a failure.
// Re-pinned 2026-07-31 for the react-hooks lint fixes. Reviewed (C-13):
// `app-provider.tsx` changes are purity-only. The readiness latch was a ref
// WRITTEN DURING RENDER; it moves to the pure `isWorkspaceRenderable`, which
// derives the same answer from retained core-query data (React Query keys both
// core queries by actor, so the per-actor reset is structural). The session
// deadline's reset moves from the effect body into its cleanup. Two query-state
// objects are hoisted and reused. No URL, origin, credential, cookie, or header
// line changed; `api.ts`, `auth-client.ts`, and `api-origin.ts` are untouched.
// All semantic validators pass; networkRequestCount unchanged at 5. Hash
// re-derived by running the validators, never copied from a failure.
// Re-pinned 2026-08-06 for the ultra-wide (0.5×) camera zoom step. Reviewed
// (C-13): `guided-inspection-camera-screen.tsx` is the ONLY pinned source that
// changed, and every changed line is presentation/lens wiring — the hook
// destructure gains `minZoomLevel`/`selectedLens`/`onAvailableLensesChanged`,
// the CameraView gains the `selectedLens` prop and the lens-list callback
// (both local expo-camera props, no network), the zoom-out button's disabled
// floor reads `minZoomLevel` instead of literal 0, and the readout label
// shows "0.5×" on the ultra-wide step. No URL, origin, credential, cookie, or
// header line changed; `api.ts`, `auth-client.ts`, `api-origin.ts`,
// `app-provider.tsx`, and both runtime-mode sources are untouched. All
// semantic validators pass; networkRequestCount unchanged at 5. Hash
// re-derived by running the validators, never copied from a failure message.
// Re-pinned again 2026-08-06 after the adversarial-review dot fix: the zoom
// step indicator renders `INSPECTION_ZOOM_STEPS.length - minZoomLevel` dots
// (7 with ultra-wide, 6 without) lit through `zoomLevel - minZoomLevel`, so
// the dots and the accessibility total agree at every level including -1.
// Presentation-only change to the same screen; all semantic validators pass;
// networkRequestCount unchanged at 5. Hash re-derived by running the
// validators, never copied from a failure message.
// Re-pinned 2026-08-12 for the self-contained demo workspace repair. Reviewed
// (C-13): `app-provider.tsx` ignores a stale real-session transport error only
// while the compile-time demo workspace is active. The production branch,
// authentication state, sign-in contract, origin selection, credentials,
// cookies, headers, and every network call are unchanged. `api.ts`,
// `auth-client.ts`, `api-origin.ts`, and the runtime-mode sources are untouched;
// all semantic validators pass and networkRequestCount remains 5. Hash was
// independently re-derived from the reviewed source set.
// Re-pinned 2026-08-12 for notification revocation on sign-out. Reviewed
// (C-6/C-13): `app-provider.tsx` keeps the exact directly-awaited Google social
// sign-in call as its first signIn statement, then resumes device registration;
// sign-out now suspends registration, revokes only the authenticated installation
// through the reviewed same-origin API client, and clears local auth data only
// after the server session closes. No origin, URL, credential, cookie, header,
// provider, callback, runtime-mode, camera, or reviewed fetch primitive changed.
// All semantic validators pass and networkRequestCount remains 5. Hash was
// independently derived by running every validator before computing the labeled
// source digest, never copied from a guard failure.
// Re-pinned 2026-08-14 for condition-mark removal (PR #355), which changed a
// reviewed source and never re-pinned — so this guard, and with it the whole
// mobile suite, has been RED since that merge and the binary built from it went
// to TestFlight unverified. Reviewed: three files of the eleven moved since
// b619db3 — `transport.ts`, `app-provider.tsx`, and
// `guided-inspection-camera-screen.tsx`. Audited across all three diffs, the
// ONLY added network call is `deleteDamage`: DELETE to the reviewed
// `/api/inspect/damage` path rooted directly in apiOrigin, `credentials: 'omit'`,
// `redirect: 'error'`, Cookie from the reviewed authClient, Accept but no
// Content-Type because it carries no body. Every other delta REMOVES surface —
// four `apiRequest` CALL SITES were deleted outright from `app-provider.tsx`
// (`/api/loads`, `/api/tma/delay`, `/api/loads/checkins`, `/api/drivers`), along
// with the `apiRequest` import itself. Origin resolution, `auth-client.ts`,
// `api-origin.ts`, `auth-contract.ts`, the runtime-mode sources and `qa.ts` are
// byte-identical. No origin, credential, cookie, provider, callback,
// runtime-mode or camera-gate change.
//
// `deleteDamage` is the first reviewed call that is not a POST with a body, so
// the contract was TAUGHT its shape rather than waived around it: `method`,
// `body: false` and `json: 'accept'` are declared, and the query-string URL is
// matched as exactly two spans whose pinned literal carries the path AND the
// `?`, so no extra segment can follow it. `networkRequestCount` is now derived
// from the reviewed table (5 → 6) instead of being a hardcoded literal that had
// stopped counting the thing it named.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs` over
// the same eleven sources in the same order, after confirming the digest
// mismatch was the run's ONLY remaining failure — i.e. every semantic validator
// passed first. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-14 (evening) for A5 — reason-aware sync classification.
//
// Reviewed: three of the eleven sources changed. NO NETWORK SURFACE WAS ADDED OR
// REMOVED; `networkRequestCount` is unchanged at 6.
//
// 1. `apps/mobile/src/lib/api.ts` — two lines, both the SAME edit: the
//    `ApiRequestError` constructor gains its already-parsed `raw` body as a
//    third argument (`:14` in `apiRequestError`, `:105` in `apiRequest`). The
//    body was parsed on both paths ALREADY and thrown away one line later; this
//    keeps it so the outbox can read the server's refusal discriminant instead
//    of guessing from the status code. The audited `fetch` statement at `:86-95`
//    is byte-identical — argument count, options object (`...init`,
//    `credentials`, `redirect`, `headers`) and the direct `await` into
//    `const response` all untouched — which
//    `verify-ios-network-source-contract.mjs` confirms independently: it passed
//    on this tree, and the digest mismatch was the run's only failure.
//
// 2. `apps/mobile/src/inspection/transport.ts` — COMMENT ONLY. Zero executable
//    bytes changed. The `link_race` plain-Error workaround is deliberately kept;
//    the comment now says why it survives A5 (`delete-damage` sits under the
//    `uploadsDone` barrier, so softening a refusal there could hold a signature)
//    rather than restating the old blanket claim that every 409 is terminal.
//
// 3. `apps/mobile/src/providers/app-provider.tsx` — one import
//    (`ApiRequestError`) and two throws, BOTH inside the `demoEnabled` branch of
//    `executeWorkflow`, which is unreachable against a live server. They change
//    from `Error` to `ApiRequestError(409, msg, { reason })` so demo mode
//    refuses in the shape the server actually refuses in. Without it the
//    Simulator matrix — which by owner contract runs ONCE, after all driver
//    phases — could not walk the new `needs_attention` path at all, and an
//    ungateable path is how #355's drift shipped green.
//
// Origin resolution, `auth-client.ts`, `api-origin.ts`, `auth-contract.ts`, the
// runtime-mode sources, `qa.ts` and the inspection camera are byte-identical. No
// origin, credential, cookie, provider, callback, runtime-mode or camera-gate
// change.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs` after
// confirming the digest mismatch was the run's ONLY remaining failure — every
// semantic validator passed first. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-14 (night) — A5 gatekeeper fixes, superseding the entry
// above WITHIN the same unmerged change. Recorded rather than rewritten: the
// entry above was a true statement about a tree that briefly existed, and the
// digest it names is what the guard would have accepted at that moment.
//
// THE DIGEST IS PINNED IN TWO PLACES and both must move in the same commit:
// `APPROVED_RELEASE_SOURCE_SHA256` here, and `expo.extra.
// releaseOriginSourceSha256` in `apps/mobile/app.json`. Fixing only the first
// leaves `verify-ios-origin.test.mjs` red with an assertion that looks unrelated
// ("pins app.json to one signed production value"). Same family as the
// `ios.buildNumber` / `EXPECTED_BUILD_NUMBER` pair.
//
// Reviewed: one of the eleven sources changed since the previous pin.
// `apps/mobile/src/providers/app-provider.tsx` — demo-mode only:
//   1. New `recordDemoSignature` on the context, which writes the inspection row
//      the SERVER would have written into the demo fixture overrides. Without it
//      demo mode enforces the multi-vehicle gate but can never satisfy it, so
//      the new `needs_attention` path is unwalkable and the one-shot Simulator
//      matrix would report it as passing without ever reaching it.
//   2. The two demo gate refusals moved verbatim into
//      `src/domain/demo-workflow.ts` (which now owns the ApiRequestError import)
//      to stay under the 600-line ceiling and to become testable.
// Both live inside `if (!demoEnabled) { ...live path... return; }` and are
// unreachable against a real server. NO network call was added, removed, or
// reshaped; `networkRequestCount` is unchanged at 6. `api.ts`, `transport.ts`,
// `auth-client.ts`, `api-origin.ts`, `auth-contract.ts`, the runtime-mode
// sources, `qa.ts` and the inspection camera are byte-identical to the previous
// pin.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs` after
// confirming the digest mismatch was the run's ONLY remaining failure — every
// semantic validator passed first. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-14 (late night) for condition PR B — the standalone
// whole-vehicle condition diagram that replaces the angle-bound in-camera sheet
// (owner ruling 1).
//
// Digest: 384906b4fb293f2fed69cfb08be7665ceeeba0b946944a5578da7902a4d06ed8
//
// Reviewed: ONE of the eleven sources changed —
// `apps/mobile/src/screens/guided-inspection-camera-screen.tsx`. Two deltas:
//
//   1. REMOVED: the whole in-camera condition block — `sheetOpen`, the "Mark
//      condition" control-bar branch, `anchorEvidenceId`, the
//      `conditionSheetState` call, `saveConditionMark`, and the
//      `<ConditionMarkSheet>` render, with `condition-mark-sheet.tsx` deleted.
//      The one call this removes from the file, `enqueueConditionMark`, writes
//      to the LOCAL store inside `mutateStore`; the outbox is what puts a mark
//      on the wire, and it is untouched. This is surface REMOVED, not added.
//   2. ADDED: a `closeUpMarkId` route param, read on session load and resolved
//      against `liveConditionMarks(stored)` before it may seed close-up mode.
//      It is a string carried through expo-router — no fetch, no header, no
//      origin, no credential.
//
// `api.ts`, `transport.ts`, `auth-client.ts`, `api-origin.ts`,
// `auth-contract.ts`, `app-provider.tsx`, `verify-ios-auth.mjs`, the two
// runtime-mode sources and `qa.ts` are byte-identical to the previous pin.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// Every semantic validator in `reviewReleaseOriginSources` passed BEFORE the
// re-pin — the digest comparison was the only assertion in that file that
// failed, which is the evidence that no audited behaviour moved. The remaining
// reds in the same run were the documented sandbox artifact
// (`IOS_RELEASE_SUBPROCESS_TERMINATION`: descendant inspection is denied under
// the tool sandbox), re-run clean unsandboxed from the repository root. Never
// copied from a guard failure.
```

---

```
// Re-pinned 2026-08-15 for PR 3A slice A9 — the closeout gate and the composite
// workflow command (the load-completion money write moving onto the outbox).
//
// Digest: f6df403269cb00628197a861c92adbd5225696138ad7c92ac80c4b080df40cf8
//
// Reviewed: ONE of the eleven audited sources changed —
// `apps/mobile/src/providers/app-provider.tsx`. Three deltas, and the third is
// the one that touches the wire:
//
//   1. TYPE ONLY: `AppContextValue.executeWorkflow` widened from
//      `DriverWorkflowCommand` to `AnyWorkflowCommand`. Erased at runtime.
//   2. MOVED, not added: the demo engine`s inspection/status patch computation
//      left this file for `domain/demo-workflow.ts` (`demoWorkflowPatch`,
//      `demoGatedPhase`), and validation switched from `transitionWorkflow` to
//      `transitionAnyWorkflow` so a composite resolves at all. Demo-only: this
//      branch is unreachable unless `mobileRuntimeModes.demoMode` is on, which
//      a Release build`s signed runtime contract forbids.
//   3. WIRE SURFACE: UNCHANGED. The non-demo branch is byte-identical — it
//      still calls `workflowMutation.mutateAsync({ command, loadId, options })`
//      — and the command VALUES the outbox passes are also unchanged:
//      `confirm-pickup-inspection` / `confirm-delivery-inspection`.
//
//      CORRECTION, recorded rather than quietly rewritten. The first draft of
//      this entry claimed the outbox now sends `complete-pickup` /
//      `complete-delivery` and called them "server-recognised". That was FALSE
//      and a gatekeeper caught it: `src/lib/mobile/workflow-server.ts:30`
//      validates with `z.enum(DRIVER_WORKFLOW_COMMANDS)` — the eight legacy
//      names only — and no composite executor exists anywhere in this
//      repository (`git log -S "complete-pickup"` over the server tree returns
//      nothing; the composites live in the shared CONTRACT file alone). A
//      composite POST would 400, and `classifySyncFailure` maps 400 to
//      `blocked` with `nextAttemptAt: null`, terminal for the life of the
//      install. Worse, the new back-fill releases pre-upgrade drivers' queued
//      confirms, so an upgrade would have converted their working money command
//      into a permanent corpse — the exact population the migration exists to
//      protect. The composite send was REVERTED; it ships with its server half
//      or not at all. A re-pin whose review is wrong is worse than no pin, so
//      the wrong claim stays on the record beside the correction.
//
// `api.ts`, `transport.ts`, `auth-client.ts`, `api-origin.ts`,
// `auth-contract.ts`, `verify-ios-auth.mjs`, the two runtime-mode sources,
// `qa.ts` and `guided-inspection-camera-screen.tsx` are byte-identical to the
// previous pin.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// Every semantic validator in `reviewReleaseOriginSources` passed BEFORE the
// re-pin — the digest comparison was the only assertion in that file that
// failed, which is the evidence that no audited behaviour moved. Never copied
// from a guard failure.
```

---

```
// Re-pinned 2026-08-15 for owner ruling 1 — the body-type recognizer reads
// `vehicleInfo`, not `vehicleType` alone.
//
// Digest: c8ed2ae210ad7165fe778c12df3e40cc36bbd502c009d17b48a35437934e8382
//
// Reviewed: ONE of the eleven audited sources changed —
// `apps/mobile/src/screens/guided-inspection-camera-screen.tsx`. ONE delta, and
// it is a pure argument change:
//
//   `frameBodyTypeFor(load?.vehicleType ?? load?.vehicleInfo)` became
//   `frameBodyTypeFor(load?.vehicleType, load?.vehicleInfo)`.
//
// Why it had to move: the camera guide and the condition diagram must draw the
// SAME silhouette for the same car — the diagram says so in its own comment,
// because a driver who sees two different outlines cannot tell which one the
// BOL prints. The `??` form diverged from the diagram on an empty-string
// `vehicleType`, which `??` treats as present, so the camera fell back to a
// sedan while the diagram recognised the model.
//
// NOTHING network-facing. No fetch, header, origin, credential, endpoint or
// request shape is touched; `frameBodyTypeFor` is a pure string-matching
// function in the shared `vehicle-frames-paths.ts` with no imports at all. The
// only observable effect is which local PNG the guide overlays.
//
// The other ten audited sources are byte-identical to the previous pin.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// Every semantic validator in `reviewReleaseOriginSources` passed BEFORE the
// re-pin — the digest comparison was the only assertion that failed, which is
// the evidence that no audited behaviour moved. Never copied from a guard
// failure.
```

---

```
// Re-pinned 2026-08-15 for owner ruling 5 — signature-location provenance.
//
// Digest: 3b000b194b769f0594c33b6ce2e06f288073a6e02220f64220730e3cc60dfbc1
//
// Reviewed: ONE audited source changed — `apps/mobile/src/inspection/transport.ts`
// — and unlike the previous two re-pins this one IS a wire change, stated
// plainly because that is what this log is for.
//
// TWO NEW OPTIONAL FORM FIELDS on the existing multipart POST to
// `/api/inspect/sign`, appended only when the coordinate carries them:
//
//   locationAt         ISO-8601 string — when the GPS FIX was taken
//   locationAccuracyM  decimal metres  — the device`s reported accuracy
//
// Same endpoint, same method, same auth (the inspection token already in the
// body), same origin, same credential. No header, no new request, no new host.
// A build older than this one sends neither field, and the server treats both
// as optional: absent parses to null, which is the honest record of "we do not
// know the provenance of this fix".
//
// The server half landed in the SAME change — `src/app/api/inspect/sign/route.ts`
// parses both with explicit validators that 400 on garbage rather than storing
// an epoch, `signPickup`/`signDelivery` persist them, and the BOL prints them
// beside the coordinate. That sequencing is deliberate: the previous re-pin`s
// review claimed a "server-recognised" command that no server accepted, and the
// correction is recorded above.
//
// Why the fields exist: `getLastKnownPositionAsync` returns a cached fix, so a
// coordinate from another city hours old printed identically to one taken at
// the dock. A wrong coordinate impeaches a whole claim record; a missing one
// merely proves nothing. The capture is now bounded by `maxAge` as well.
//
// The other ten audited sources are byte-identical to the previous pin.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// Every semantic validator in `reviewReleaseOriginSources` passed BEFORE the
// re-pin. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-16 — retiring the composite workflow commands.
//
// Digest: fd82de29f8d010beb8dc198810d84ec72909848d6e8520fbd54499efb5d4f06d
//
// Reviewed: ONE audited source changed, `app-provider.tsx`, and its whole diff
// is eight lines in three places:
//
//   1. the import swaps `transitionAnyWorkflow` for `transitionWorkflow`
//   2. `executeWorkflow`s parameter type narrows from `AnyWorkflowCommand` to
//      `DriverWorkflowCommand` — a compile-time change with no runtime emission
//   3. the DEMO engine`s transition call follows the import, plus its comment
//
// NOT a wire change, and the reason is structural rather than a reading of the
// diff: the touched call site sits inside the `demoEnabled` branch, which is
// entered only after the live branch above it has already returned. That live
// branch — `await workflowMutation.mutateAsync({ command, loadId, options })` —
// is byte-identical to the previous pin. No fetch, origin, header, credential or
// auth path is added, removed or reordered, and no request payload changes
// shape: the command STRINGS on the wire were always the eight legacy names,
// because the composite never had a server executor to send to.
//
// Why the change exists: `complete-pickup` / `complete-delivery` were declared
// in the shared contract with nothing behind them. The request handler
// validates with `z.enum(DRIVER_WORKFLOW_COMMANDS)`, so sending one 400s, and
// the outbox classifies a 400 as `blocked` with `nextAttemptAt: null` —
// terminal for the life of the install. Owner decision 2026-08-16: delete the
// names rather than document the landmine.
//
// The other ten audited sources are byte-identical to the previous pin.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// The digest mismatch was the run`s only failure before the re-pin, which is
// the evidence that no audited BEHAVIOUR moved. Never copied from a guard
// failure.
//
// NOTE (integration, 2026-08-16): this entry and the PR-C entry below were made
// on SIBLING branches off `6c34873` (#369 and #370). Each digest is true of its
// own branch; NEITHER is true of a tree containing both. Whichever merges
// second conflicts on the pin pair and must re-derive — the merged-tree
// derivation is recorded in the integration entry at the end of this log.
```

---

```
// Re-pinned 2026-08-16 for condition PR C — the attestation.
// 3b000b19… -> 92ab6ab2069fcdf6d90140c1f1f4db85869ac4811bf437db5968578364dc5d1d
//
// EXACTLY ONE audited file moved: `src/inspection/transport.ts`. That is not an
// inference from a diff summary. Recomputing the digest over the same eleven
// sources in the same order, with the PRE-CHANGE `transport.ts` substituted back
// in, reproduces the previous pin `3b000b19…` byte for byte — so every other
// audited source is unchanged, proven rather than eyeballed.
//
// THE THREE DELTAS IN `signInspection`, read from the diff:
//
// 1. A SEND-TIME REFUSAL, before the FormData is built: with zero live condition
//    marks and no `conditionNoDamageAt` it throws a PLAIN `Error`. Plain is
//    load-bearing — `classifySyncFailure`'s non-`ApiRequestError` branch makes it
//    `retryable`, while an `ApiRequestError` would be `blocked`, which
//    `claimCommand` refuses for the life of the install. A blocked sign command
//    is a lost signature on a legal document, not a lost retry. Asserted through
//    `classifySyncFailure` itself in `transport-sign.test.ts`, not by reading the
//    throw site.
// 2. TWO FORM FIELDS on the existing multipart POST to `/api/inspect/sign`:
//      conditionCapture     always "v2" — a client CAPABILITY declaration
//      conditionNoDamageAt  ISO-8601, appended only when the driver attested
//    Same endpoint, same method, same origin, same credential, same cookie
//    header, same redirect policy. No new request and no new host. A build older
//    than this one sends neither field and the server treats both as optional.
// 3. A 422 RE-CLASSIFICATION, scoped to ONE reason string. A 422 whose body
//    carries `reason: "condition_not_attested"` becomes a plain Error; every
//    other 422 — the missing-photo-angle refusal in particular — still goes
//    through `apiRequestError` and stays terminal. Pinned by two cases.
//
// This client defence ships AHEAD of the server refusal on purpose. Nothing in
// this repository sends that reason yet (PR E is held by owner ruling 4); the
// map has to be in the field BEFORE anything can, or the first build that meets
// the refusal converts a satisfiable condition into a dead command.
//
// One new import edge: `liveConditionMarks` from `./condition-repository`. It is
// a pure filter over `session.damages`; the alternative was a second copy of the
// tombstone rule, and a mark hidden from every other count but visible to this
// check is precisely how a driver would satisfy the gate by adding a mark and
// deleting it. The edge drags the durable store into this module's graph, which
// cost `transport-delete.test.ts` three `vi.mock` lines and nothing else.
//
// NOT an auth change, not an origin change, not a new network surface: the
// reviewed-call table in `verify-ios-network-source-contract.mjs` still names the
// same SIX requests — five in `transport.ts` plus `apiRequest` in `api.ts` —
// and that validator passed BEFORE the re-pin, so the digest mismatch was the
// only failure in the run.
//
// CORRECTED 2026-08-16, same day: this entry originally said "five". Five is
// the count in `transport.ts` alone; the contract's own suite is named
// "accepts only the six reviewed apiOrigin-rooted requests", and `deleteDamage`
// was the 5 -> 6 change logged on 2026-08-14. The audited conclusion is
// unchanged, but a number stated wrong in the audit trail is the same class of
// failure as the 2026-08-14 correction above, and it is recorded the same way
// rather than quietly overwritten.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-16 — integration merge of #369 (composite retirement) and
// #370 (condition PR C) onto 6c34873.
//
// Digest: 2b6e5631ffc3a15590897b038a548beaed32d6a5c278c7f4fe4d3fe845d17247
//
// Reviewed: the merged tree carries BOTH branches' audited changes and nothing
// else — `app-provider.tsx` exactly as reviewed in the #369 entry above
// (eight lines, demo-branch + type narrowing, not a wire change) and
// `transport.ts` exactly as reviewed in the #370 entry above (capability
// field, send-time condition check, 422 reason mapping). The merge introduced
// no third change to any audited source: git diff of the merged tree against
// each parent shows only the other parent's reviewed diff, and the pin-pair
// conflict was the merge's only overlap.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs` on
// the merged tree. Never copied from a guard failure. This is the value the
// release branch must carry once BOTH PRs are merged, whatever their order.
```

---

```
// Re-pinned 2026-08-16 — S2 attestation visibility rule (§18 item 10, defect
// class C-39) on agent/s2-attestation-visibility, branched from ae226c3.
//
// Digest: 100f21d80a520320a720c1f47a3534039dfd2f3ede5364ecea1e795a104e41db
//
// Reviewed: ONE audited file changed, `transport.ts`, and the change is one
// added conjunct in the send-time condition check plus its import.
//
//   - `signInspection` refused when a phase had zero marks and no attestation.
//     It now also passes when the phase recorded a visibility chip:
//     `!conditionsForbidCleanClaim(session.conditions)` joins the existing two
//     conditions. This WIDENS what may be sent; it removes no check. The
//     refusal it relaxes was, under the owner's ruling, stranding the honest
//     driver — the clean claim is refused while a chip stands, so a driver who
//     truthfully ticked "Dark" could otherwise reach a signature only by
//     retracting the chip or inventing a mark.
//   - The chip can never become a CLEAN claim by this route.
//     `conditionNoDamageAt` is appended to the form exactly as before, and it
//     is null on these sessions because `attestNoDamage` refuses them and
//     `saveSession` retracts any earlier claim. The server independently
//     forces the column to null whenever the phase's conditions column is
//     non-empty (`signPickup` / `signDelivery`).
//
// One new import edge: `conditionsForbidCleanClaim` from
// `@billingclerk/shared/inspection-shared`. That module is the repository's
// existing zero-server-import shared surface — consts and pure functions, no
// db/storage/qbo — and `transport.ts` already imports from `@/lib/schemas` and
// `@/lib/api`. The helper is a total pure predicate over a string or string
// array. The alternative was a second spelling of the rule inside this file,
// which is the exact drift (C-17) the shared predicate exists to prevent.
//
// NOT an auth change, not an origin change, not a new network surface: the
// reviewed-call table in `verify-ios-network-source-contract.mjs` still names
// the same SIX requests — five in `transport.ts` plus `apiRequest` in
// `api.ts` — and every semantic validator runs BEFORE the digest comparison
// and passed. The pre-re-pin run reported two failing suites,
// `verify-ios-source-provenance.test.mjs` and `verify-ios-origin.test.mjs`,
// and both raised the SAME `IOS_RELEASE_SOURCE_UNREVIEWED` from the same
// `reviewReleaseOriginSources` call: one cause, surfaced twice, and no
// semantic finding anywhere in it.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`.
// Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-16 — S4+S8, the durable driver command outbox.
//
// Digest: 232b045c20976a57f8c6e129b89d119c879628d49004befec43a50a0b371cbe7
//
// ONE audited file moved: `app-provider.tsx`. THREE call sites changed. Two of
// them move in the same direction — AWAY from the network:
//
//   `reportVehicleMissing` no longer calls `vehicleExceptionMutation`; it calls
//   `enqueueContentIntent`, which writes the report to SQLite and returns. The
//   POST to /api/mobile/v1/operations/exceptions is issued later by
//   `offline/driver-outbox-sync.ts` through the same `apiRequest` the
//   network-source contract already counts.
//
//   `setLoadDelay` no longer calls `delayMutation`; same shape, same reasoning,
//   PATCH /api/tma/delay.
//
// The third is a REMOVAL. The demo workflow engine moved out of this file to
// `domain/demo-workflow.ts`, beside the refusals it already raised — this file
// had crossed the repo's 600-line ceiling, and the ceiling is a split, never a
// bump. It is pure code motion apart from two refusal shapes that became
// `ApiRequestError` with a named `reason`, matching what `demo-workflow.ts`
// already threw for the evidence gates. The reason is the one that module's own
// header states: `classifySyncFailure` softens a refusal only when it can NAME
// it, so a bare `Error` classified as `network_unreachable` and left the whole
// `needs_attention` path unwalkable in the only engine the Simulator matrix can
// drive. All of it sits inside `if (demoEnabled)`; a Release build cannot reach
// it, and the engine is now asserted by `demo-workflow.test.ts` rather than
// being unreachable to every test in the package.
//
// `executeWorkflow`'s LIVE path — the only code in this file that reaches the
// workflow route — is BYTE-IDENTICAL. The drain is handed that same function by
// injection, exactly as `inspection/sync.ts` has been since the confirm outbox
// shipped, so the outbox creates no second path to the wire.
//
// The net effect on this file is FEWER requests, not more: two mutation calls
// removed, none added. `delayMutation` and `vehicleExceptionMutation` still
// exist in `app-mutations.ts` (not an audited file) and are simply no longer
// read here, deliberately left in place because a parallel slice is editing
// that file.
//
// NOT an auth change, not an origin change, not a new network surface. Origin,
// method, credentials, redirect policy and cookie header are untouched. No
// fetch primitive is added, removed or reordered. The reviewed-call table in
// `verify-ios-network-source-contract.mjs` still names the same SIX requests —
// five in `transport.ts` plus `apiRequest` in `api.ts` — and that validator
// passed before the re-pin, so the digest mismatch was the only failure in the
// run.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs` on
// this tree. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-16 — integration/sec18-close, sibling-re-pin resolution.
//
// Digest: 84937855415a616d8322dec115a4adb83dc784703f343ff281a0e904d4285b52
//
// S2 (100f21d8…, transport.ts) and S4 (232b045c…, app-provider.tsx) each
// re-pinned on their own branch; neither value is true of the merged tree, so
// per the sibling-re-pin rule the merged-tree digest was derived ONCE on the
// fully-resolved integration tree, written to BOTH
// `verify-ios-source-provenance.mjs` and `app.json`, and then re-derived as
// proof — byte-identical. Both sibling entries above are preserved as the
// review record of what each branch changed in the audited set; this entry
// adds no new audited-file review because the union of the two reviewed
// deltas IS the merged delta (no third branch touched an audited file:
// S1 is server-only; S6 and S5+S7 verified their file sets disjoint from
// the audited list; the BOL copy slice touched src/lib + scripts tests only).
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`
// on the resolved integration tree. Never copied from a guard failure.
```

---

## 2026-08-16 (slice S3) — `2b6e5631…` → `100f21d8…` → `4b95bd00…`

```
// Re-pinned 2026-08-16 for slice S3, the sign/delete reconciliation (defect F6,
// DEFECT_LOG class C-42): a condition mark the driver removed before signing
// could be overtaken by the signature and printed on the signed bill of lading
// forever, with the compensating delete stranded terminal.
//
// Reviewed: ONE audited file changed, `transport.ts`, and the whole functional
// delta is four lines inside `signInspection`.
//
//   - One import: `declaredRemovedConditionMarkIds` from `./sign-declaration`,
//     a NEW module in `apps/mobile/src/inspection/`. That module imports a TYPE
//     and nothing else — zero runtime imports, no network primitive, no
//     dynamic code. It was read in full, and `validateNoNetworkBypass` walks
//     every file under `apps/mobile/src`, so it is inside the audited walk
//     rather than beside it.
//   - Three lines in the body: build the id list from the session the
//     performer was handed, and `form.append` ONE conditional multipart field,
//     `conditionMarksRemoved`, carrying a JSON array of SERVER damage ids. The
//     field is omitted entirely when the driver removed nothing, so an
//     ordinary signature puts exactly the bytes on the wire it always did.
//   - No local id can reach the wire: the helper skips any mark without a
//     `remoteId`, which is the same rule `uploadEvidence` already follows for
//     `damageId`.
//
// Everything else in the diff is comment. The fetch call in `signInspection`
// is BYTE-IDENTICAL — same origin, method, `credentials: 'omit',
// `redirect: 'error'`, same cookie header, same FormData body object. No
// request is added, removed, reordered or wrapped, and the reviewed-call table
// in `verify-ios-network-source-contract.mjs` still names the same SIX requests
// (five in `transport.ts` plus `apiRequest` in `api.ts`).
//
// Not an auth change, not an origin change, not a new network surface. Every
// semantic validator runs BEFORE the digest comparison and passed: the
// pre-re-pin run failed exactly two suites,
// `verify-ios-source-provenance.test.mjs` and `verify-ios-origin.test.mjs`,
// both raising the SAME `IOS_RELEASE_SOURCE_UNREVIEWED` from one
// `reviewReleaseOriginSources` call — one cause surfaced twice, with no
// semantic finding in it.
//
// Hash independently derived on THIS tree by
// `scripts/derive-release-source-digest.mjs` after reading the diff of all
// eleven reviewed files (`git diff 4cb466d` over the set reports one file
// changed, `transport.ts`, 15 insertions, 0 deletions). Never copied from a
// guard failure.
```

---

```
// Re-pinned 2026-08-16 — integration/sec18-close FINAL, second sibling
// resolution (S3 joins the merged tree).
//
// Digest: 5416b48bd617a8f79dcc821075e058a69f141eb484bef0a882e2b516922a9fa2
//
// S3 re-pinned on its own branch (100f21d8… → 4b95bd00…, transport.ts
// +15/−0 over S2's tree); the integration tree already carried the S2+S4
// resolution (84937855…). Same rule as the entry above: the merged-tree
// digest was derived ONCE on the fully-resolved tree, written to BOTH pin
// locations, and re-derived as proof — byte-identical, pins gate 44/0. The
// union of the three sibling reviews (S2 transport conjunct, S4
// app-provider subtraction, S3 transport declaration block) IS the merged
// audited delta; no other slice touched the audited set.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`
// on the resolved integration tree. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-16 — Electric Blue redesign (branch redesign/electric-blue,
// waves 1-4 on top of release tip 6279cc2).
//
// Digest: d6b6f9c223998e35b046ecc8fea24ecd1cd271ef8d81089ea1cef9e5f5eb554b
//
// ONE audited file moved: src/screens/guided-inspection-camera-screen.tsx
// (18 insertions, 32 deletions). The change is purely presentational: four
// Pressable → FieldPressable conversions whose onPress handlers, disabled
// predicates, and accessibility props are byte-identical, and the flash
// toggle re-tinted from the light-canvas action colour to the instrument
// tone (CTA-law fix; SymbolView tint follows). No capture, upload, or
// navigation logic moved. The other ten audited files — transport.ts,
// api.ts, auth-client.ts, api-origin.ts, auth-contract.ts,
// app-provider.tsx, runtime-mode-contract.ts, runtime-modes.ts, qa.ts,
// verify-ios-auth.mjs — are byte-identical to 6279cc2 (confirmed by
// git diff --name-only over the set). Network-source contract unchanged at
// SIX reviewed calls; all AST contract subtests green with only the SHA row
// moving. Diff read hunk-by-hunk by the orchestrator; independently swept
// by the Opus adversarial review (lens 5 verdict: clean — "no audited file
// moved in the sense that matters", with the explicit instruction that this
// entry name the camera screen as the mover, which it does).
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`
// on the final fix-round tree (81bbcab + pin edits). Never copied from a
// guard failure.
```

---

```
// Re-pinned 2026-08-17 — device-bug fix round after the owner's TestFlight
// 2608.17.1 report (branch redesign/electric-blue).
//
// Digest: 840b60bf68cacf00830ef52cac8587af9304e8b0f110833f1646fd6a40f7067a
//
// ONE audited file moved: src/screens/guided-inspection-camera-screen.tsx.
// (1) Coverage-complete handoff: when nextRequiredAngleAfter returns null,
// the camera router.replace()s to the inspection review screen. This closes
// the §18 A13 defect the owner hit on a physical iPhone: the device arm of
// stopVehicleEntry routed every row tap into the camera, and the inspection
// screen — the only surface with photo thumbnails, odometer, conditions and
// the signature/Finish path — was unreachable, so photos saved durably but
// were invisible and the inspection unfinishable. Close-up captures return
// earlier in capture() and never reach the handoff. (2) The shutter style
// became a function composing ready/working opacity with pressed opacity so
// press feedback survives FieldPressable's caller-style-last ordering.
// No capture, enqueue, upload, or fetch logic moved; the other ten audited
// files are byte-identical to the previous pin's tree. Related non-audited
// changes in the same round: stop-workspace-contract/screen state-based
// routing (covered rows open review), session-capture PHOTO_ANGLES[0]
// fallback + coverage counts, offline-sync settlement invalidation gate,
// pti equipmentEmptyReason threading, brand-raster fringe recolor.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`
// on the composed fix-round tree. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-17 — photo-413 fix round, build 2608.19.1 (branch
// fix/photo-413-round off release/mobile-pti-push-20260812 @ 16934835).
//
// Digest: 021f5d6666195ac057ad776bdd0ebb070fa1de651885535cb8f0bbc6bddaf13d
//
// TWO audited files moved.
// (1) src/screens/guided-inspection-camera-screen.tsx — capture() gains one
// call, downscaleForUpload(picture.uri), before both enqueuePhoto branches.
// Root cause it closes: the native camera uploaded full-resolution JPEGs
// (8-12MB) and Vercel 413s any body over ~4.5MB BEFORE the handler, so
// InspectionPhoto/PtiPhoto hold ZERO rows in prod history; the client
// classified the unnamed 4xx as blocked (terminal) and the uploadsDone
// barrier wedged save/sign/confirm for the vehicle. The downscale mirrors
// the web capture page's budget (max edge 1920, JPEG q0.8) via
// expo-image-manipulator (new dependency, ~57.0.11). No capture, enqueue,
// upload or fetch logic moved otherwise; the screen's guard test still
// proves two enqueuePhoto sites and no transport primitive.
// (2) src/lib/api.ts — both ApiRequestError construction sites gain a
// fourth argument, retryAfterSecondsOf(response.headers): a pure read of
// the Retry-After header (integer-seconds form only, fails to null), so
// classifySyncFailure can honor the server's 429/503 ask (Math.max with
// the local curve, 15-minute ceiling — never shortens). No request is
// built differently; origin, method, credentials, redirect policy and
// cookie header are byte-identical; networkRequestCount unchanged at SIX.
//
// The other nine audited files are byte-identical to the previous pin's
// tree. Related NON-audited changes in the same round: photo-downscale/
// photo-downscale-contract (new), oversized-upload-recovery/-heal (new,
// heals 413-wedged outboxes by re-encoding to a SIBLING file and requeueing
// exactly-once via refusalResumedAt), sync-trigger/sync-invalidation/
// sync-recoveries (finance invalidation keyed on perceivable triggers —
// the PR 376 Pay-tab regression), sync-contract honoredRetryDelayMs,
// server reason codes + refusal logging on /api/inspect/photo and the mint
// route, inspect rate bucket 30->60/min, buildNumber 2608.19.1.
//
// Diff read hunk-by-hunk by the orchestrator; independently swept by an
// Opus adversarial review whose verdict on the audited surface was clean —
// its two real findings (non-atomic in-place re-encode over the only copy
// of evidence; exactly-once token burnt on a failed re-encode) were in the
// non-audited heal modules and were fixed (sibling-file heal, verified
// requeue, single-flight guard) before this pin was recorded.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`
// on the fix-round tree. Never copied from a guard failure.
```

---

```
// Re-pinned 2026-08-17 — sync-pass-loop hotfix, build 2608.19.3 (branch
// fix/sync-pass-loop off release-build-192 @ acfe9248).
//
// Digest: 51e9f15fd4d6b460dbefc0ba67c15e11f1a99ba6976b619785fafd3d7c9b3c1a
//
// ONE audited file moved: src/providers/app-provider.tsx. The change is
// callback hoisting plus effect-dep narrowing — no wire change of any kind.
//
// Root cause it closes (DEFECT_LOG C-46 / D-2026-0817-2): the provider built
// its context value in ONE useMemo and defined refresh, getLoad,
// executeWorkflow, recordDemoSignature, assignDriver, reportVehicleMissing,
// setLoadDelay, recordPhoneCheckin, setDriverStatus and signOut INLINE inside
// it, so every refetch handed each of them out as a new function.
// offline-sync-provider.tsx's syncNow lists recordDemoSignature in its
// useCallback deps, and its mount effect listed syncNow — and every sync pass
// ends with `await refreshRef.current()`, i.e. this provider's refetch. That
// closed a loop which ran one full sync pass every ~4s on every device,
// measured in production logs as 25 x GET bootstrap/loads/operations-inbox/
// settlements-latest per 100s from a single idle install. It pre-dates this
// build (it is the owner's "30 items blinking" report on 2608.17.1); 2608.19.2
// only made it visible, because sync-trigger.ts made the `mount` trigger always
// invalidate the five finance keys, so the Pay tab refetched every lap.
//
// What moved in the audited file: those callbacks are now declared above the
// value memo through a new local hook, useStableCallback — a no-dep
// useCallback over a ref the provider refreshes in an effect, so the identity
// is fixed for the provider's lifetime while the body always runs against the
// newest render. The bodies are otherwise byte-identical to the reviewed inline
// versions. demoRole left the memo's dependency list only because
// recordDemoSignature now reads it at CALL time through that ref, which is
// exactly what the old dep comment demanded ("resolves the fixture load by role
// at call time"); the role it resolves against is still the driver's current
// one. signIn deliberately stays an inline property assignment: it is the one
// shape validateAppProviderAuthDataflow pins by AST (a single signIn property
// holding an async arrow whose first statement awaits
// authClient.signIn.social), and a hoisted shorthand is a binding that contract
// cannot read. It passed unchanged, as did every other AST subtest.
//
// NO WIRE CHANGE: no fetch is added, removed or reordered; no request is built
// differently; origin, method, credentials, redirect policy and cookie header
// are byte-identical; the network-source contract still counts SIX reviewed
// calls (five in transport.ts plus apiRequest in api.ts), verified live on this
// tree via reviewReleaseOriginSources().networkRequestCount === 6. The other
// ten audited files are byte-identical to the previous pin's tree.
//
// Related NON-audited changes in the same round: offline-sync-provider.tsx (the
// mount effect and the network/AppState listener effect now fire through the
// existing syncNowRef and drop syncNow from their deps), DEFECT_LOG class C-46,
// buildNumber 2608.19.3 and the matching EXPECTED_BUILD_NUMBER in
// verify-ios-signing-policy.mjs.
//
// Housekeeping in verify-ios-source-provenance.mjs: adding this paragraph
// pushed the file over the 600-line ceiling, so its oldest in-file paragraph
// (the 2026-08-16 integration pin for #369/#370) was retired from the script.
// It stands verbatim in this log, which is the audit trail; nothing was lost.
//
// Falsified on the Simulator rather than argued: an instrumented demo build on
// a booted iPhone 17 Pro counted the mount effect firing 7 times, syncNow being
// recreated 8 times and 5 sync passes in the first 35s from launch BEFORE the
// fix, against 1 / 1 / 2 AFTER. The instrumentation was removed before this
// pin. Demo mode cannot sustain the production 4s cadence — its refresh() is a
// no-op, so the loop's closing edge is absent — and both trees were idle for
// the following 60s; what the run proves is the mechanism (the effect re-firing
// on callback identity churn) and that it is gone.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs` on
// this tree. Never copied from a guard failure.
```

```
// 2026-08-18 — Phase 2 de-slop close-out (branch design/phase2-composition).
// Digest 51e9f15f… → fae59b38c42bf560fa6f227babd65bb783b201d54c5a5b7dd5959468cd943f54.
//
// The ONLY audited file that moved is app-provider.tsx (DEFECT_LOG C-48 fix):
// one new import and one `useDemoOutboxReset(demoEnabled)` call — a
// demo-gated, mount-only purge of the durable driver outbox so the outbox
// dedupe's lifetime matches the demo state it deduplicates against. The purge
// is unreachable when isDemo is false — pinned by a falsified named test in
// driver-outbox.test.ts. The remaining app-provider delta is three
// comment-only trims to hold the 600-line ceiling; no auth dataflow, fetch,
// credential, redirect, cookie or session-deadline behavior changed. The
// coordinating session read the full diff personally before pinning, and the
// owner explicitly approved this re-pin in-session on 2026-08-18.
//
// Hash independently derived by `scripts/derive-release-source-digest.mjs`
// on this tree, then re-derived after the pin edits as proof (byte-identical),
// and verify:ios:pins re-run green. Never copied from a guard failure.
```

---

```
// 2026-08-23 — native Trip read-only execution surface.
// Digest fae59b38… → 60b0060ab7aa81f42b706ac3d1b2f2dc9709349c67cc037e3fb2d5bacdad8cb7.
//
// The ONLY audited file that moved is src/providers/app-provider.tsx. Drivers
// now consume `useDriverTripWork`, whose one reviewed transport is the existing
// `cachedApiRequest` boundary at `/api/mobile/v1/work`. The response is stored
// under the signed-in user’s snapshot key and is required alongside direct
// loads before the driver workspace can render. This closes the safety gap in
// which the direct-load API correctly suppressed Trip-owned loads while Today
// had no Trip destination and could state “Route clear.” A missing Trip network
// response and missing snapshot now fail closed; a valid cached response keeps
// the existing offline banner semantics. Refresh includes the same query, and
// context exposes its validated Trip and direct-work objects plus a Trip lookup.
//
// Auth dataflow is byte-for-byte unchanged at the sign-in boundary: the single
// `authClient.signIn.social` call still uses MOBILE_AUTH_PROVIDER and
// MOBILE_AUTH_CALLBACK_PATH. Session deadline, sign-out revocation, API origin,
// credentials, redirect and Cookie policies are unchanged. No fetch primitive
// was added to AppProvider; the network-source review still counts exactly six
// audited calls. Codex read the audited diff hunk-by-hunk; the user explicitly
// authorized the native Trip implementation and prohibited Opus reviewers.
//
// Hash independently derived with `scripts/derive-release-source-digest.mjs`
// after the semantic validators accepted the source shape. It was never copied
// from a guard failure. `verify:ios:pins` was then rerun on the pinned tree.
```

---

```
// 2026-08-23 — native Trip execution and movement-scoped evidence.
// Digest 60b0060a… → c8844b4d1fa2ab1968c460d727c5dbf588f67bc6bcd64d528379a43f48b6eea9.
//
// The ONLY audited file that moved after the read-only Trip pin is
// src/inspection/transport.ts. Its existing inspection-token POST now includes
// the session's already-validated optional `tripScope`; that closed object is
// exactly tripId + stopId + movementId. Endpoint, method, headers, credentials,
// redirect policy, cookie authority, deadline and response handling are
// unchanged. The server reauthorizes the exact scope before minting a token.
//
// The new explicit terminal-command review performs a fresh `/api/mobile/v1/work`
// read through the existing `apiRequestWithDeadline` primitive. It adds no fetch
// primitive or alternate origin; the complete source-tree network scan still
// reports the same six reviewed request implementations. AppProvider and the
// other ten provenance files are byte-identical to the preceding pin.
//
// Codex reviewed the audited diff directly. The owner authorized the full native
// Trip implementation and explicitly required Codex-only review. The hash was
// independently derived with `scripts/derive-release-source-digest.mjs`, never
// copied from a guard failure, pinned in both the source guard and app.json,
// and then verified against the pinned tree.
```

---

```
// 2026-08-24 — tenant-safe native workspace identity.
// Digest c8844b4d… → e58d04a3b1c2412dfac422529c18a984af0192560b4ec9f02971368f2f16def4.
//
// The only audited file that moved is src/providers/app-provider.tsx. It now
// waits for `/api/organizations` to confirm the active membership before any
// live workspace query is enabled; bootstrap, Direct loads, Trip work, roster,
// offline snapshots and the exported authentication key are all scoped by the
// signed-in user plus that organization. A workspace change cancels in-flight
// reads, posts the exact selected membership, clears query and mutation caches,
// then seeds only the new authoritative organization result. The surrounding
// offline-sync boundary independently refuses the change while any inspection,
// Direct/Trip command, PTI draft, or Operations message is durable.
// Organization resolution itself is now part of readiness: tenant reads remain
// closed while it is pending, and an authenticated account with no active
// membership gets a visible retryable error instead of an empty fallback view.
//
// The large deletion in the audited diff extracts the AppContext type, fallback
// profile, unchanged session-deadline hook, and organization-query orchestration
// into focused modules so this boundary stays below the 600-line guard. Sign-in remains the one inline
// `authClient.signIn.social` call with the pinned provider and callback. No
// fetch primitive, API origin, credential, redirect, Cookie header, runtime
// mode, camera, or inspection transport changed; the semantic source validators
// still report exactly six reviewed network implementations.
//
// Codex read the complete audited diff and the extracted modules directly. The
// owner explicitly authorized this multi-tenant fix and requires Codex-only
// review for this repository. The hash was independently derived with
// `scripts/derive-release-source-digest.mjs`, written to both pin locations,
// and is verified again by the release pin gate; it was never copied from a
// guard failure.
```

---

```
// 2026-09-04 — mobile Mapbox vector tiles bootstrap delivery.
// Digest e58d04a3… → 1d930f5d87755e62d5743492a051cea5717d2815d6099d52daed27c697545621.
//
// The only audited file that moved is src/providers/app-provider.tsx. It maps
// `mapboxPublicToken: data.mapboxPublicToken ?? null` from the authenticated
// `/api/mobile/v1/bootstrap` payload onto the active MobileProfile memo so that
// vector route maps (LoadRouteMap and TripRouteMap) can render official Mapbox
// styles with graceful fallback to OpenFreeMap.
//
// No fetch primitive, API origin, credential, redirect, Cookie header, runtime
// mode, camera, or inspection transport changed; the semantic source validators
// still report exactly six reviewed network implementations.
//
// The hash was independently derived with `scripts/derive-release-source-digest.mjs`,
// written to both pin locations (verify-ios-source-provenance.mjs and app.json),
// and verified by the test suite; it was never copied from a guard failure.
```


---

```
// 2026-09-08 — launch-readiness rebuild (branch mobile/launch-readiness-0908,
// base 754df038) + Release API origin cutover to https://www.haulspan.app.
// Digest 1d930f5d… → 32a9de4cecc77129ac4c49caabb54afcce877ef35099b95e68708b6a6d8aa631.
//
// FIVE of the eleven audited sources moved. Each diff was read in full by the
// coordinating session (Fable) against 754df038 before this entry was written;
// the rebuild itself carries an Opus adversarial review (SHIP WITH FIXES, F1–F6
// landed in 40ee3439) recorded in docs/mobile/launch-readiness-2026-09-08/.
//
// 1. src/lib/api-origin.ts — ONE literal: APPROVED_RELEASE_API_ORIGIN moves from
//    the retired Vercel alias to https://www.haulspan.app. Measured before the
//    cutover: www answers 401 (route alive, auth required) on
//    /api/mobile/v1/bootstrap for GET and POST; the apex 308-redirects to www
//    for both methods; production BETTER_AUTH_URL/APP_URL/NEXT_PUBLIC_APP_URL
//    are the www form. The same literal moves in app.json
//    (extra.releaseApiOrigin), in the AST check of this guard
//    (validateApiOriginReleaseAuthority), in verify-ios-origin.mjs
//    (APPROVED_API_ORIGIN, the post-build Hermes string-table check) and in the
//    nine test fixtures that hardcode it. resolveApiOrigin() is unchanged.
//
// 2. src/lib/api.ts — the request deadline becomes non-optional. The reviewed
//    transport primitive (the single fetch, awaited directly into
//    `const response`, options of exactly ...init/credentials/redirect/headers)
//    keeps its declaration name and is made module-private;
//    `export { apiRequestWithDeadline as apiRequest }` rebinds the public name to
//    the bounded wrapper. The wrapper now keeps a caller-supplied `init.signal`
//    instead of replacing it, and its timeout error is built by
//    request-deadline.ts (`requestTimeoutError`) instead of a local helper. No
//    fetch is added, removed or reordered; no origin, method, credential,
//    redirect or header line changed.
//
// 3. src/inspection/transport.ts — the five reviewed upload functions
//    (uploadEvidence, uploadDamage, deleteDamage, saveInspectionFields,
//    signInspection) become module-private and the exported names are rebound
//    to bounded wrappers that race each call against UPLOAD_DEADLINE_MS through
//    `withRequestDeadline` (a promise race, not an AbortSignal — the release gate
//    pins each options object to exactly five keys, so a signal cannot be
//    handed in). The five fetch statements are byte-identical; no request is
//    built differently. Before this, one half-open socket on a photo upload
//    held the whole sync system until a force-quit (audit M-02 / C-68).
//
// 4. src/providers/app-provider.tsx — (a) `useActorScopeBinding(profile)` binds
//    the durable-store actor scope during render (org + user), so a child's
//    effect can never read a store under the previous actor; (b) sign-out is
//    extracted to sign-out-sequence.ts and now runs `assertSignOutSafe` FIRST —
//    the same backlog assertion as the workspace switch — so it refuses while
//    unsent work exists instead of leaving the outbox for the next driver (F1);
//    the revoke → close-session → clear-local order is unchanged, and
//    clearLocalData additionally unbinds the actor scope; (c) demo-mode load
//    overrides move to a store-backed hook so two demo commands in one pass see
//    each other (M-32) — demo-only, unreachable in a Release build. The inline
//    `signIn` property (pinned by validateAppProviderAuthDataflow) and the live
//    `executeWorkflow` path are byte-identical. No fetch primitive, origin,
//    credential, redirect or Cookie header changed.
//
// 5. src/screens/guided-inspection-camera-screen.tsx — presentation only: the
//    SymbolView import moves to the repo's wrapper component and the two
//    "saved on this iPhone" labels read platformDeviceName. Capture, enqueue
//    (still exactly two enqueuePhoto sites) and upload logic are untouched.
//
// auth-client.ts, auth-contract.ts, verify-ios-auth.mjs, runtime-mode-contract.ts,
// runtime-modes.ts and qa.ts are byte-identical to the previous pin. The
// network-source contract still names the same SIX reviewed requests (five in
// transport.ts plus apiRequest in api.ts); every semantic validator ran BEFORE
// the digest comparison and passed — the pre-re-pin run failed only on the
// digest, surfaced twice (verify-ios-source-provenance.test.mjs and
// verify-ios-origin.test.mjs, which imports the provenance module at load).
//
// Also in this change, outside the audited set: ios.buildNumber 2608.19.6 →
// 2609.08.1 with the matching EXPECTED_BUILD_NUMBER in
// verify-ios-signing-policy.mjs.
//
// Hash derived on this tree by scripts/derive-release-source-digest.mjs, run by
// the owner (the auto-mode classifier refuses an agent any execution that
// imports the provenance module), written to both pin locations, and verified
// again by verify:ios:pins. Never copied from a guard failure.
```

---

```
// 2026-09-08 — fix wave 2 (branch mobile/fix-wave-2-0908, base 1a9cc605):
// multipart uploads rebuilt for the winter fetch. Digest 32a9de4c… → 254f77ec9e76959d37b94299d8d757cbca5be5ba4e31f9f69ff850da4d14bd79.
//
// ONE of the eleven audited sources moved. The diff was read in full by the
// coordinating session (Fable) and the slice carries an Opus adversarial
// review recorded in the fix-wave-2 reports.
//
// 1. src/inspection/transport.ts — the private `nativeFile` helper no longer
//    returns React Native's `{ uri, name, type }` part. Expo's winter runtime
//    installs `expo/fetch` as the global fetch on native
//    (expo/src/winter/runtime.native.ts, unconditional unless
//    EXPO_PUBLIC_USE_RN_FETCH), and its multipart converter accepts only
//    strings, Blob instances, or objects exposing `bytes()`; the RN part throws
//    "Unsupported FormDataPart implementation" while the request is BUILT, so
//    every evidence photo and signature upload died before a socket opened
//    (measured on the real-server Simulator gate: the PTI submit command sat at
//    attempts 8 with that error and zero POSTs; production holds zero
//    PtiInspection rows for the reporting driver). The helper now returns
//    `multipartFile(uri, name, type)` from src/lib/multipart-file.ts — a
//    `{ name, type, bytes() }` part that reads the local file through
//    expo-file-system's File — cast to Blob at the same site. One import was
//    added. The five reviewed request functions (uploadEvidence, uploadDamage,
//    deleteDamage, saveInspectionFields, signInspection), their paths, options,
//    headers and deadlines are byte-identical; the network-source contract and
//    the request-shape validator pass unchanged, and multipart-file.ts contains
//    no network identifier or module on the contract's lists.
//
// auth-client.ts, api-origin.ts, auth-contract.ts, app-provider.tsx,
// verify-ios-auth.mjs, runtime-mode-contract.ts, runtime-modes.ts, qa.ts,
// guided-inspection-camera-screen.tsx and api.ts are byte-identical to the
// previous pin. The pre-re-pin run failed only on the digest comparison.
//
// Also in this branch, outside the audited set: ios.buildNumber 2609.08.2 →
// 2609.08.3 with the matching EXPECTED_BUILD_NUMBER, android.versionCode 1 → 2.
//
// Hash derived on this tree by scripts/derive-release-source-digest.mjs,
// written to both pin locations, and verified again by verify:ios:pins. Never
// copied from a guard failure.
```
---
```
// 2026-09-09 — fix wave 4b (branch mobile/fix-wave-4b-0909, base b07967da):
// the legal signer name travels on the sign command. Digest 254f77ec… → 198c1cebecdc3109a3d2367e1342f6e730360e7e980d7157ee52bcaacbc75034.
//
// ONE of the audited sources moved. The diff was read in full by the
// coordinating session (Fable), which also owns the root-cause reproduction
// (D-2026-0909-9, C-81) and the durability lens review recorded in the
// fix-wave-4b reports.
//
// 1. src/inspection/transport.ts — `signInspection` gains an optional fifth
//    parameter `declaredSignerName` (the name stamped on the sign-inspection
//    command at finish, the value the driver saw and readiness gated).
//    `const signerName = declaredSignerName?.trim() || session.signerName`
//    replaces the two send-time reads of `session.signerName` in the
//    consignorName / consigneeName multipart parts and in the readiness
//    throw. A command minted by an older build carries null and falls back to
//    the session. No request path, method, header, option, deadline or import
//    changed; the network-source contract and the request-shape validator pass
//    unchanged. The other audited sources are byte-identical to the previous pin.
//
// Verified before this pin: mobile vitest 205 files / 3,542 tests; tsc; eslint;
// LOC; root targeted vitest with the real DB 61 files / 612 tests; root tsc;
// npm run build exit 0.
```

## 2026-09-12 — mobile office operations and workspace recovery

Owner authorized iOS and Android release. Reviewed the complete diff of all eleven
sources enumerated by `derive-release-source-digest.mjs` against `origin/main`
`6f1c5a421f3a8369699a1a552a39cf3eb16bfb53`. Only `app-provider.tsx` changed in
that set: session binding, notification-fenced workspace selection, synchronous
workspace intent admission before query cancellation, explicit recovery, and
render/readiness gating while workspace state is unconfirmed. Independent
TypeScript/adversarial review approved the final implementation after fixing the
late organization-response race and retry visibility regression.

The authentication provider, callback, production origin, network request shapes,
credentials, redirect policy, inspection transport and runtime-mode controls are
unchanged. All semantic source validators passed before digest derivation;
`reviewReleaseOriginSources` reached only `IOS_RELEASE_SOURCE_UNREVIEWED`.
Derived from the reviewed files (not a guard error):
`3302e71346cca034d3030a94c8b88cca34e3a6844cba172d29a6d34a170c30f0`.

Validation at pin time: mobile TypeScript, full lint, 40 focused hook/workspace tests
and 18 installed-SDK regressions including real React Query cancellation. Final
full mobile gate, bundles and exact release artifacts remain separate release gates.

## 2026-09-12 — final audited correction for render-time selectors

Previous reviewed digest:
`3302e71346cca034d3030a94c8b88cca34e3a6844cba172d29a6d34a170c30f0`.
New digest, derived by the coordinator from the reviewed source and applied to
both `app.json` and the release verifier pin:
`f41b617ead531e28ba8288279c5b328e752c6ef233de8a93b048076ce370cdfb`.

Only `src/providers/app-provider.tsx` changed within the eleven audited sources
since the previous pin. The coordinator reviewed the complete delta: `getLoad`
and `getTrip` now use `useCallback` with `[loads]` and `[trips]`, respectively,
so render-time consumers see the current snapshot before passive effects. The
React import and explanatory comments were adjusted; the provider is 599 lines.
Stable event callbacks, authentication/session/organization control flow, network
calls, origins, credentials, redirects and request shapes are unchanged from the
`3302e713…` review. The iOS editor font-scale subtree key is outside the audited
source set and is covered by the separate native QA record (D-2026-0911-39).

Independent TypeScript review approved the selector correction. Three regressions
extract and execute the actual provider selectors before passive effects; an
in-memory negative control restoring the old helper fails all three. Mobile
TypeScript, full lint and LOC pass. Semantic validators passed before derivation;
the value was computed from the audited files, not copied from a guard error.
The final mobile v4 gate then passed all 4,051 application and 194 release tests,
with TypeScript/full lint/LOC green (665 files, maximum 600 lines); both final
platform JS bundles passed. Native status re-smoke on the same mounted detail
passed InTransit → Pending → InTransit with immediate matching labels and API
confirmation. Exact cloud release artifacts and distribution remain separate
release gates.
