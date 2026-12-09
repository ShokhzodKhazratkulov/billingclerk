BUILDER REPORT — F1 / F2 / F3 (apps/mobile, branch mobile/launch-readiness-0908)
Nothing committed, pushed, stashed, or checked out. All restores during falsification were done BY EDIT.

================================================================================
FILES CHANGED
================================================================================

NEW SOURCE
  src/lib/actor-scope.ts — the per-actor scope every device-global durable store
      now resolves through: ActorScope {userId, orgId}, bindActorScope /
      currentActorScope / requireActorScope (throws, mirroring
      trip-outbox-store.ts's storageKey), actorScopedKey, and
      adoptUnscopedDocument (the one-shot pre-upgrade migration).
  src/lib/request-deadline.ts — UPLOAD_DEADLINE_MS (60s), SYNC_QUEUE_DEADLINE_MS
      (120s), requestTimeoutError (FetchError shape so isTransportFailure
      classifies it), withDeadline / withRequestDeadline. Zero network imports.
  src/providers/actor-scope-binding.ts — actorScopeForProfile (pure: the
      signed-out fallback profile and a missing orgId map to null) +
      useActorScopeBinding, called DURING render in app-provider.
  src/providers/sign-out-sequence.ts — runSignOut: the sign-out ORDER, extracted
      from app-provider.tsx so it is assertable in node (and to get that file
      back under the 600-LOC ceiling). Asserts the backlog FIRST.
  src/inspection/command-projection.ts — pure `updateCommandItem`, split out of
      store.ts at the 600-LOC ceiling; store.ts re-exports it, so no importer
      changed.

F1(a) — PER-ACTOR SCOPE ON THE THREE UNSCOPED STORES
  src/offline/driver-outbox-store.ts — documentKey() = actorScopedKey(
      'billingclerk.driver.outbox.v1', requireActorScope('Saved driver
      commands')); reads go through adoptUnscopedDocument.
  src/inspection/store.ts — same for 'billingclerk.offline.store.v2'; the v1
      LEGACY key is now REMOVED after its migration for the same reason.
  src/pti/pti-store.ts — same for 'billingclerk.pti.store.v1'.

F1(b) — SIGN-OUT IS GATED LIKE THE WORKSPACE SWITCH
  src/providers/workspace-switch-gate.ts — one assertWorkspaceExitSafe(scope,
      exit) with WorkspaceExit = 'workspace-switch' | 'sign-out';
      assertWorkspaceSwitchSafe (unchanged message) and assertSignOutSafe
      ("… before signing out.") are thin aliases over it.
  src/providers/app-provider.tsx — useActorScopeBinding(profile) during render;
      signOut delegates to runSignOut with assertDrained: assertSignOutSafe;
      clearLocalData also calls bindActorScope(null). CONFIRMED: more-screen.tsx
      already catches signOut and alerts 'Sign out incomplete' (more-screen.tsx
      :61-72) — not edited.

F1(c) + F3 — WHO A BLOCKED ROW BELONGS TO, AND HOW IT COMES BACK
  src/inspection/auth-resume.ts — rewritten. shouldResumeAuthenticationCommands
      now takes (lastKey, currentKey, lastUserId, currentUserId); new pure
      shouldResumeBlockedRow(row, currentKey, currentUserId) is THE shared rule
      for all three outboxes.
  src/inspection/store-types.ts, src/offline/driver-outbox-types.ts,
  src/offline/trip-outbox-types.ts — new durable column blockedUserId.
  src/inspection/store.ts, src/offline/driver-outbox-store.ts,
  src/offline/trip-outbox-store.ts — `?? null` in each migration seam.
  src/inspection/command-repository.ts — deferCommand stamps blockedUserId from
      currentActorScope() (not plumbed: the owner cannot disagree with the
      document key); resumeAuthenticationCommands now uses shouldResumeBlockedRow.
  src/offline/driver-outbox.ts — deferIntent stamps blockedUserId; NEW
      resumeAuthenticationIntents(authenticationKey).
  src/offline/trip-outbox.ts — deferTripIntent stamps blockedUserId from
      scope.userId; NEW resumeAuthenticationTripIntents(scope, key).
  src/providers/sync-recoveries.ts — SyncRecoveryState gains lastResumedUserId;
      runOneShotRecoveries takes the scope and now runs ALL THREE resumes.
  src/providers/offline-sync-provider.tsx — passes tripOutboxScope to
      runOneShotRecoveries.
  src/offline/driver-outbox-fixtures.ts — blockedUserId: null.

F2 — DEADLINES
  src/lib/api.ts — the reviewed `apiRequest` function declaration is now
      MODULE-PRIVATE and `export { apiRequestWithDeadline as apiRequest }`
      rebinds the name every importer uses. So lib/workflow.ts,
      offline/driver-outbox-sync.ts and lib/operations.ts are bounded without a
      single call-site edit, and there is no unbounded apiRequest left to reach
      for. The audited fetch statement is byte-for-byte unchanged (see GATE
      RESULTS: the network SHAPE contract still passes). A caller-supplied
      `signal` is respected (`init?.signal ?? controller.signal`).
  src/inspection/transport.ts — the five reviewed raw fetches (uploadEvidence,
      uploadDamage, deleteDamage, saveInspectionFields, signInspection) are now
      module-private and exported through bounded wrappers at UPLOAD_DEADLINE_MS.
      NOT an AbortController, and that is forced: verify-ios-network-request-
      shape.mjs `strictProperties` pins those options objects to EXACTLY
      {method, credentials, redirect, headers, body} and fails on a sixth key,
      and each fetch must be awaited directly into `const response`. So the bound
      is on the promise, not the socket — documented at length in
      request-deadline.ts. See OPEN QUESTIONS.
  src/offline/sync-isolation.ts — runSyncQueue races work() against
      SYNC_QUEUE_DEADLINE_MS and reports QUEUE_TIMEOUT_MESSAGE through onFailure.
  src/offline/driver-outbox-sync.ts — syncDriverOutbox races the run against
      DRIVER_SYNC_DEADLINE_MS and RELEASES `activeRun` when it fires
      (`if (activeRun === run)` so a newer pass's latch is never stolen).
  src/providers/use-offline-queue-summary.ts — refreshSummary returns empty when
      there is no bound actor. Required: it runs on a store-change subscription
      and on syncNow's signed-out branch, both `void`ed, so a scope refusal there
      would have been an unhandled rejection.

TESTS TOUCHED FOR THE SCOPE CHANGE (mechanical)
  20 suites gained `bindActorScope(ACTOR_UNDER_TEST)` + a scoped key constant;
  ~27 kv-store mocks gained `removeItem`; 3 command/intent fixtures gained
  blockedUserId. Files: inspection/{closeout-gate, condition-attestation,
  condition-closeup-handoff, condition-repository, condition-repository-commands,
  confirm-retirement, finish-contract, oversized-upload-heal,
  oversized-upload-recovery, qa, refusal-recovery, repository, session-capture,
  signature-location, sync, sync-contract, transport-delete, transport-sign,
  vin-prerequisite-wedge}.test.ts, offline/{driver-outbox, driver-outbox-chain,
  driver-outbox-money, driver-outbox-sync, operations-outbox, sync-isolation,
  trip-outbox, trip-outbox-contract, trip-outbox-sync}.test.ts,
  pti/{pti-repository, pti-sync}.test.ts.

NOT TOUCHED: src/screens/**, src/components/**, src/design/**, src/app/**,
app.json, scripts/**. (git status shows churn there — that is the other
builder's in-flight work in the same tree, not mine.)

================================================================================
TESTS ADDED — and what reddened when the implementation was broken
================================================================================
Every falsification below was applied by EDIT, the named suite was run, and the
file was restored by EDIT (never `git checkout`).

1. src/providers/sign-out-sequence.test.ts (5 tests) — "asserts the backlog
   BEFORE anything else happens", "refuses, and leaves the session completely
   untouched", "does not assert when there is no actor…", "keeps the session open
   and resumes registration if revocation fails", "clears local data even when
   the server session cannot be closed".
   BROKE: deleted `if (sequence.scope) await sequence.assertDrained(...)`.
   RED: "asserts the backlog BEFORE anything else happens", "refuses, and leaves
        the session completely untouched", "keeps the session open and resumes
        registration if revocation fails", "clears local data even when the
        server session cannot be closed".

2. src/providers/workspace-switch-gate-store.test.ts (+2) — "sign-out is gated by
   the same backlog as a workspace switch", "reads EVERY durable writer before
   letting the actor go".
   BROKE: assertSignOutSafe → `return Promise.resolve()`.
   RED: "sign-out is gated by the same backlog as a workspace switch",
        "reads EVERY durable writer before letting the actor go".

3. src/offline/driver-outbox-scope.test.ts (NEW, 3 tests) — "two users on one
   device do not share a driver outbox", "refuses to open the document at all
   with nobody signed in", "MIGRATION: a pre-upgrade device hands its queue to
   the first actor, once".
   BROKE (a): documentKey() returns the unscoped STORAGE_KEY.
   RED: "two users on one device do not share a driver outbox",
        "MIGRATION: a pre-upgrade device hands its queue to the first actor, once".
   BROKE (b): removed `await storage.removeItem(unscopedKey)` from
        adoptUnscopedDocument.
   RED: "MIGRATION: a pre-upgrade device hands its queue to the first actor,
        once" + actor-scope.test.ts "hands it to the FIRST actor and deletes the
        global key" and "gives a SECOND actor nothing once the first has adopted".

4. src/lib/actor-scope.test.ts (NEW, 10 tests) — binding, refusal, the
   half-formed-profile case, key separation/encoding, and the four adoption cases.
   (Falsified together with #3b above.)

5. src/providers/actor-scope-binding.test.ts (NEW, 4 tests) — signed-out
   fallback → null; demo actor is stable across relaunch.

6. src/inspection/auth-resume.test.ts (rewritten, 9 tests) — "does not resume
   commands blocked under a DIFFERENT user", "revives a row parked by a PREVIOUS
   session of the same driver", "re-arms for a NEW driver even if the key
   repeats", "still revives a row written before the owner column existed", …
   BROKE: deleted the `row.blockedUserId !== currentUserId` clause from
        shouldResumeBlockedRow.
   RED: auth-resume.test.ts "does not resume commands blocked under a DIFFERENT
        user" AND driver-outbox-sync.test.ts "does NOT revive under a different
        user".
   NOTE — a real finding during falsification: the first version of "does NOT
   revive under a different user" passed for the WRONG reason (the second driver's
   scoped document is simply empty, so the predicate was never consulted). It was
   rewritten to re-stamp the blocked row's blockedUserId inside the CURRENT
   actor's document — the only path where a foreign row can be present, i.e. the
   adopted pre-upgrade document — and a separate test now covers the scoping
   property explicitly ("a second driver's own queue never contained the row at
   all"). Before that rewrite this named test did NOT redden.

7. src/offline/driver-outbox-sync.test.ts (+3) — "revives an intent blocked under
   a previous session when the same user signs in again", "does NOT revive under
   a different user", "a second driver's own queue never contained the row at
   all"; the existing 401 test also now asserts blockedUserId.
   BROKE: resumeAuthenticationIntents skips every intent.
   RED: "revives an intent blocked under a previous session when the same user
        signs in again".

8. src/offline/trip-outbox-sync.test.ts (+1) — "revives when the same driver
   signs in again, and not for anyone else". (Same predicate as #6; reddens under
   the same break for the userId half.)

9. src/inspection/repository.test.ts (+2) — "a second driver signing in sees NONE
   of the first driver's sessions", "refuses to open the store with nobody signed
   in". (Same mechanism as #3a, on the inspection store.)

10. src/offline/sync-isolation.test.ts (+2) — "a queue that HANGS costs only
    itself" (fake timers, never-resolving work(), asserts nothing settles at
    119s and the failure lands at 121s, then the NEXT queue still drains),
    "leaves no timer behind when the queue answers in time".
    BROKE: runSyncQueue back to `return await work()`.
    RED: "a queue that HANGS costs only itself" (5s hang, then failure).

11. src/lib/api.test.ts (NEW, 5 tests) — "apiRequest aborts at the deadline",
    "the abort classifies as a transport failure, so the queue retries", "is the
    SAME function as apiRequestWithDeadline", "still rejects a path that is not
    root-relative /api/", "honours a caller that brought its own signal".
    BROKE: re-exported the raw primitive as `apiRequest`.
    RED: "apiRequest aborts at the deadline", "the abort classifies as a
         transport failure, so the queue retries", "is the SAME function as
         apiRequestWithDeadline".

================================================================================
GATE RESULTS (verbatim last lines, run from apps/mobile)
================================================================================

$ npm run typecheck
> @billingclerk/mobile@1.0.0 typecheck
> tsc --noEmit
(no output; exit 0)

$ npx vitest run
 Test Files  143 passed (143)
      Tests  2500 passed (2500)
   Start at  00:57:28
   Duration  2.80s (transform 2.61s, setup 0ms, collect 7.57s, tests 1.74s, environment 12ms, prepare 4.33s)
(baseline was 137 files / 2449 tests — +6 files, +51 tests, 0 failing)

$ npx eslint src/providers src/offline src/inspection src/pti src/lib
(no output; exit 0 — 0 errors, 0 warnings across every directory this slice owns)

$ npm run lint      ***2 errors, BOTH outside this slice***
  18:1  error  'expo-symbols' import is restricted from being used. Import SymbolView from '@/components/symbol-view' instead — it maps SF Symbol names to Material icons so they render on Android too  no-restricted-imports
✖ 2 problems (2 errors, 0 warnings)
  src/maps/load-route-map.tsx:11 and src/maps/trip-route-map.tsx:18. These come
  from a `no-restricted-imports` rule the OTHER builder added to eslint.config.js
  while this slice was finishing (the file changed on disk mid-run); src/maps/**
  is neither mine to edit nor covered by it. `npm run lint` was CLEAN (0 errors,
  0 warnings, whole tree) immediately before that rule landed.

$ npm run check:loc
> node scripts/check-loc.mjs
Mobile LOC gate passed for 455 files (max 600).

$ npm run verify:ios:pins    ***FAILS ON PROVENANCE ONLY — NOT RE-PINNED***
ℹ tests 46
ℹ suites 4
ℹ pass 45
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 882.662875

✖ failing tests:

test at scripts/verify-ios-source-provenance.test.mjs:103:3
✖ reviews the real mobile sources and returns a stable SHA-256 link (211.359541ms)
  Error [ReleaseGuardError]: Release-origin sources do not match the explicitly reviewed source digest.
      at releaseError (file:///Users/usaid/Developer/BillingClerk/apps/mobile/scripts/release-guard-errors.mjs:38:10)
      at reviewReleaseOriginSources (file:///Users/usaid/Developer/BillingClerk/apps/mobile/scripts/verify-ios-source-provenance.mjs:552:11)
      at async TestContext.<anonymous> (file:///Users/usaid/Developer/BillingClerk/apps/mobile/scripts/verify-ios-source-provenance.test.mjs:104:20)
      at async Test.run (node:internal/test_runner/test:1409:7)
      at async Suite.processPendingSubtests (node:internal/test_runner/test:974:7) {
    code: 'IOS_RELEASE_SOURCE_UNREVIEWED'
  }

  Interpretation for the coordinator: this is C-13 (a pinned review digest going
  stale), NOT a contract break. The SHAPE suites are green —
  "▶ iOS application network source contract … ✔ (516.411042ms)" passes, as do
  "callback scheme and device artifact identity" and "signing entitlement and
  provisioning profile evidence", and inside the provenance suite the 20 other
  assertions (including "rejects a source change that was not explicitly
  reviewed") pass. Only APPROVED_RELEASE_SOURCE_SHA256 is stale, because three
  digest-pinned files changed: src/lib/api.ts, src/inspection/transport.ts,
  src/providers/app-provider.tsx. Re-pin per
  docs/mobile/RELEASE_SOURCE_PIN_LOG.md after review; I did not re-pin.

================================================================================
MIGRATION NOTES
================================================================================
1. THREE DOCUMENTS ARE RE-KEYED ON UPGRADE. 'billingclerk.driver.outbox.v1',
   'billingclerk.offline.store.v2' and 'billingclerk.pti.store.v1' become
   `<base>:<encodeURIComponent(orgId)>:<encodeURIComponent(userId)>`. The
   encoding is deliberate: without it a userId containing ':' could forge another
   actor's key (asserted in actor-scope.test.ts).
2. ADOPT-ONCE-THEN-DELETE. adoptUnscopedDocument copies the old global document
   to the scoped key for the FIRST actor to read after the upgrade and then
   REMOVES the global key. Rationale in code: an installed base has real queued
   work (a signed inspection, a COD attestation, a PTI submission) and reading
   only the scoped key would make it vanish silently on the first launch after
   the update. The delete is what makes it exactly-once — leaving it would let
   the next driver inherit the same backlog, i.e. the defect wearing a scope.
   The inspection store's v1 LEGACY key ('billingclerk.inspection.sessions.v1')
   is now removed after its migration for the identical reason; it previously
   survived, which under scoping would have re-migrated for every new actor.
3. THIS REQUIRES `removeItem` ON THE KV STORE. expo-sqlite/kv-store provides it;
   every test double in the repo was given one. A double without it now throws
   "storage.removeItem is not a function" on the adoption path.
4. ADOPTION IS ATTRIBUTION, NOT PROOF. The global document records no owner, so
   the first actor to sign in after the upgrade inherits it. If a device changes
   hands during the upgrade window, that inheritance is wrong — and it is the
   single case blockedUserId cannot help with either, because the rows predate
   the column. The alternative (discard) was judged worse. Worth one line in the
   release notes for support.
5. NEW DURABLE COLUMN `blockedUserId` on OfflineCommand, DriverIntent and
   TripExecutionIntent, defaulted through each store's migration seam. Rows
   written by an older build read back null and stay RESUMABLE by design (see
   shouldResumeBlockedRow's doc comment); refusing them would strand exactly the
   work F3 exists to un-strand.
6. THE SCOPE IS AMBIENT, NOT A PARAMETER. Rationale is in actor-scope.ts's
   header: inspection/repository.ts alone exposes ~40 entry points screens call
   directly, and threading a scope through them would have pushed the change into
   files this slice does not own. bindActorScope is called during AppProvider's
   render (not an effect) so a child effect can never read a store under the
   departing actor's scope.
7. DEMO KEYS ARE STABLE. demoProfile(role) returns the compile-time constants
   `demo-<role>` / `demo-signal-lane`, so a demo device's key is identical on
   every relaunch and the C-48 mount purge (use-demo-outbox-reset.ts →
   purgeDemoDriverOutbox) still finds the document it exists to clear. Asserted
   in actor-scope-binding.test.ts. One behaviour change worth knowing: switching
   demo ROLE mid-session now switches demo outboxes, because the demo actor is
   per-role.

================================================================================
OPEN QUESTIONS
================================================================================
A. THE FIVE INSPECTION UPLOADS ARE BOUNDED BUT NOT CANCELLED. F2(b) asked for an
   AbortController; the release gate makes that impossible without re-pinning the
   audited request SHAPE (verify-ios-network-request-shape.mjs:130-141 pins those
   options objects to exactly five keys via strictProperties, and
   verify-ios-network-source-contract.mjs:225-233 requires each reviewed fetch to
   be awaited directly into `const response`). I chose the promise race and did
   NOT touch the shape. If the coordinator wants a true abort, it needs a
   reviewed change to the contract (adding `signal` to the allowed transport
   options) — that is a decision above this slice.
B. `apiRequest` NOW MEANS TWO THINGS INSIDE src/lib/api.ts: a module-private
   reviewed primitive (the name the gate walks for) and the exported deadlined
   wrapper. This is legal ESM and documented in place, but it is unusual and a
   reviewer should see it deliberately rather than discover it.
C. SIGN-OUT CAN NOW REFUSE. A driver with an unsyncable backlog (e.g. a
   permanently `needs_attention` refusal) cannot sign out until it is resolved.
   That is the intended gate and it matches the workspace switch, but the product
   may want an escape hatch (a support-only force sign-out that reports what it
   discards). Not built; out of slice.
D. THE SYNC-PASS DEADLINE IS 120s AND THE DRIVER-QUEUE LATCH DEADLINE IS ALSO
   120s (DRIVER_SYNC_DEADLINE_MS is a local constant so the latch is released
   even when syncDriverOutbox is called outside a runSyncQueue boundary). The
   values are reasoned in comments but not measured against a real slow network.
E. NOT AUDITED BY ME: whether any screen effect can now reach a durable store in
   the window between sign-out and unmount and take the new refusal. The one
   always-on path (useOfflineQueueSummary) is guarded; the screen-level ones were
   out of my edit scope.

================================================================================
DEFECT_LOG ENTRY DRAFT (append to docs/DEFECT_LOG.md — I did not edit the file)
================================================================================

### C-68 · A per-actor scope is applied to some durable client stores and not
their siblings, and the guard that would catch it is mounted on the route the
defect does not take

**Symptom.** A driver signs out at the end of a shift with a queued COD
attestation, a signed inspection and a PTI submission still on the phone. The
next driver signs in on the same device, the app syncs, and the first driver's
work is sent to the server under the second driver's session — attributed to the
wrong person, on the wrong settlement.

**Mechanism.** Five durable client stores existed. Two were keyed by actor and
refused to open without one: `offline/trip-outbox-store.ts` (key includes orgId
AND userId, throws when either is missing) and `offline/operations-outbox.ts`.
Three were DEVICE-GLOBAL — `billingclerk.driver.outbox.v1`,
`billingclerk.offline.store.v2`, `billingclerk.pti.store.v1` — with the same
lifetime as the app install and no owner recorded anywhere in the document.

The project had ALREADY built the guard for exactly this hazard:
`assertWorkspaceSwitchSafe` reads all five stores and refuses a change of
workspace while any of them holds live work. But it was reachable from ONE route.
`runWorkspaceSwitch` (offline-sync-provider.tsx) called it; `signOut`
(app-provider.tsx) did not, and signOut is the transition drivers actually take
— every shift, on a shared phone. It cleared the query cache and the stored
organization, which is precisely the state a reviewer looks at to decide "does
sign-out clean up?", and left the three unscoped documents untouched.

The same asymmetry appeared one layer down. A 401 stamps
`blockedAuthenticationKey` on the blocked row, and the recovery that revives such
rows compared only that key against the current session's key. Since the key is
`sessionId:orgId`, a DIFFERENT user's fresh session compares unequal to the
previous user's key exactly as a re-authenticated SAME user does — so the
recovery could not tell "the driver signed in again" from "somebody else picked
up the phone".

**Standing prevention.**
- A durable client store's key is part of its type, not its convention. When one
  store in a family is keyed by actor, EVERY sibling is, and the accessor throws
  without a scope rather than falling back to a global key. `src/lib/actor-scope.ts`
  is the one place that decides this; new stores route through it.
- Every route that hands a device's durable state to a different actor runs the
  SAME assertion. `assertWorkspaceExitSafe(scope, exit)` names its routes in a
  closed union (`'workspace-switch' | 'sign-out'`), so a third route has to add
  itself to the type rather than silently inherit nothing.
- A row parked by an authentication failure records WHO was signed in, not only
  which session. A recovery predicate that can distinguish "new session" from
  "new person" needs both.
- Migrating an unscoped store adopts once and DELETES the source key; an adoption
  that leaves the global document behind reproduces the original defect under a
  scope.

**Why didn't our process catch this?** Because the guard existed, was correct,
was tested, and was mounted on the route the defect does not take — so every
review that asked "is the workspace boundary enforced?" got a true answer about
the wrong transition, and `workspace-switch-gate-store.test.ts` was green the
whole time. Nothing in the codebase or the suite enumerated the routes by which
a device's durable stores change owner, so sign-out was never compared against
the switch; and no test ever ran a second actor against the same storage, so the
three unscoped keys read as an implementation detail rather than as a shared
mailbox. Related to C-32 (the gate is real and nothing can reach it) and C-40 (a
second, older client reaches the same transition through its own route), but
distinct: here the second route is not old or obscure, it is the primary one, and
the store family had already solved the problem twice out of five times.
