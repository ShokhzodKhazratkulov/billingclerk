ADVERSARIAL "PRODUCTION HARM" AUDIT — Haulspan iOS/Android (apps/mobile @ 754df038)
Lens: auth/session, tenancy scope, outbox durability + exactly-once, money rails,
sync races, cache coherence, deadlines/retry, sign-out privacy, cold start.
All paths below were traced client -> server. Tree read-only; one existing vitest
file was run unmodified (driver-outbox-sync.test.ts, 22 passed).

VERDICT: 1 launch-blocking (P0) / 2 high (P1) / 0 medium. All three are CONFIRMED —
each is a full traced path, not a hypothesis. The common shape: a correct guard exists
for one route and the harm reaches production through the sibling route nobody named.

================================================================================
PRODUCTION HARM (ranked)
================================================================================

F1 [CONFIRMED] [P0] [C-6, and NEW CLASS variant]
    Sign-out is the ungated twin of the workspace switch: the driver, inspection and
    PTI stores are DEVICE-GLOBAL, survive sign-out, and are then drained under the
    next person's session — with the auth-resume recovery actively reviving them.

Where (client):
  apps/mobile/src/providers/app-provider.tsx:444-486  — signOut(); clearLocalData at :481-484
      clears ONLY queryClient + the stored org. No durable store is cleared, no
      backlog is checked.
  apps/mobile/src/offline/driver-outbox-store.ts:14   — 'billingclerk.driver.outbox.v1'  (GLOBAL)
  apps/mobile/src/inspection/store.ts:35              — 'billingclerk.offline.store.v2'  (GLOBAL)
  apps/mobile/src/pti/pti-store.ts:75                 — 'billingclerk.pti.store.v1'      (GLOBAL)
  CONTRAST — the two stores somebody DID scope:
  apps/mobile/src/offline/trip-outbox-store.ts:14-19  — key includes orgId AND userId,
      and throws without them.
  apps/mobile/src/offline/operations-outbox.ts:46     — scoped the same way.
  apps/mobile/src/providers/offline-sync-provider.tsx:469 — assertWorkspaceSwitchSafe()
      blocks an ORG SWITCH while any queue is non-empty. This is the guard that exists.
      It is called from exactly one place (grep: only :469). signOut never calls it.
  apps/mobile/src/offline/driver-outbox-contract.ts:429-462 — nextEligibleIntent() has
      no actor/session predicate at all; eligibility is status + due-time only.
  apps/mobile/src/inspection/auth-resume.ts:1-9 — shouldResumeAuthenticationCommands()
      returns true whenever the current authenticationKey DIFFERS from the last one.
  apps/mobile/src/inspection/command-repository.ts:27-52 — resumeAuthenticationCommands()
      un-blocks every 'authentication_required' command whose blockedAuthenticationKey
      is not the CURRENT key. authenticationKey is `${sessionId}:${orgId}`
      (app-provider.tsx:502-506), so a different USER always produces a different key.
      There is no userId comparison anywhere in the predicate.
  apps/mobile/src/screens/more-screen.tsx:52,64 — signOut is a normal UI affordance.

Where (server — the attribution that makes it money):
  src/lib/mobile/expense-server.ts:189-200 — submitDriverExpense() takes the driver from
      `actor.driverId` (the SESSION), never from the request body; the idempotency lock
      is `${actor.orgId}:expense:${input.requestId}`, so replaying another person's
      requestId under a new session is not a collision, it is a NEW claim for that session's driver.
  src/app/api/mobile/v1/inspections/route.ts:49,71,76,240-246 — evidence/movement rows
      are written against `ctx.driverId` / the load's driverId from the authenticated context.

Path:
  1. Driver A works a shift out of signal: files an expense claim, a COD report, taps
     Arrived/Departed, shoots inspection photos, signs a PTI. All of it lands durably in
     the three global stores. (This is the design working.)
  2. A hands the phone over — pool truck, shift change, termination, a dispatcher
     troubleshooting — and taps Sign out (more-screen.tsx:64). Nothing is drained,
     nothing is cleared, nothing warns. The org-switch backlog gate is not on this route.
  3. Driver B signs in. `needsAuth` flips false, `isReady` true, the mount effect fires
     syncNow (offline-sync-provider.tsx ~:383).
  4. runOneShotRecoveries -> shouldResumeAuthenticationCommands(lastKey=null, B's key)
     -> true -> resumeAuthenticationCommands un-blocks A's 401-blocked inspection commands.
  5. Every queue drains with `Cookie: authClient.getCookie()` = B's cookie (lib/api.ts:107).
  6. submitDriverExpense books A's claim against B's driverId. The PTI submission and the
     inspection evidence are attributed to B (or, where the load is not B's, refused 403
     -> permanently blocked, and A's evidence is unrecoverable — see F3).

Harm:
  - Money misattribution with no detection surface: B's expense list and B's settlement
    carry A's fuel/toll/lumper claims. A's claims are gone from A's book entirely. Nothing
    on either side says a different person filed them; the office approves against B's name.
  - COD: if B holds `money.manage` (owner/admin/accountant on a shared office phone) the
    cash attestation for A's load is filed as B's — the wrong human is on the record for cash.
  - Compliance/privacy: A's DVIR/PTI signature and inspection photos are uploaded as B's
    work product. That is a falsified inspection record, signed by the wrong driver.
  - Reverse direction: A's queued work is visible to B in-app ("Saved on this iPhone",
    expenses-screen.tsx:362-385) with amounts and categories.

Fix (minimal, correct):
  a. Introduce a `DriverOutboxScope {userId, orgId}` mirroring `TripOutboxScope` and key
     driver-outbox-store.ts:14, inspection/store.ts:35 and pti/pti-store.ts:75 by it,
     exactly as trip-outbox-store.ts:14-19 already does (throw when scope is absent).
     This alone makes steps 3-6 unreachable regardless of clearing.
  b. app-provider.tsx signOut: run the same backlog assertion the org switch runs before
     revoking (offline-sync-provider.tsx:469), so a driver cannot walk away from unsent work.
  c. inspection/auth-resume.ts: take the userId as a second argument and refuse to resume
     across a userId change (a sessionId change for the SAME user must still resume — that
     is the case the function was written for).
Named tests that must go red on the broken code:
  - apps/mobile/src/providers/workspace-switch-gate-store.test.ts
      "sign-out is gated by the same backlog as a workspace switch"
  - apps/mobile/src/offline/driver-outbox.test.ts
      "two users on one device do not share a driver outbox"
  - apps/mobile/src/inspection/auth-resume.test.ts (new)
      "does not resume commands blocked under a DIFFERENT user"

Class: C-6 (cross-tenant/cross-actor isolation gap) by consequence, but the mechanism is
new: the scope lives in a CLIENT storage key, and two of five durable stores got it while
three did not. NEW CLASS candidate — "A per-actor scope is applied to some durable client
stores and not their siblings, and the guard that would have caught it is mounted on the
route the defect does not take." Why our process missed it: the workspace-switch gate made
"stores vs. identity change" look SOLVED, and every gate test drives switchOrganization.
Grep of apps/mobile/src/{offline,inspection,providers,pti}/*.test.ts for sign-out returns
nothing — no suite ever changes the signed-in actor.

--------------------------------------------------------------------------------

F2 [CONFIRMED] [P1] [C-17]
    The request deadline exists, is documented as load-bearing, and is wired to the
    finance writes and the snapshot only. Every request the SYNC ENGINE makes is
    unbounded, and one hung socket wedges all five queues for the process lifetime —
    silently, with the retry timer never armed.

Where:
  apps/mobile/src/lib/api.ts:31-90 — the deadline and its own rationale: "iOS can leave a
      socket waiting on a dead network for minutes... A hang is worse than an error,
      because there is no state to recover from and nothing to show the driver."
      apiRequestWithDeadline is the wrapper. apiRequest (:92-127) has NO deadline.
  Callers that got it: lib/finance.ts:74,101,158 and offline/snapshot.ts:87. That is all.
  Callers on the sync path that did NOT:
      apps/mobile/src/lib/workflow.ts:62            — sendWorkflowCommand (the outbox's main rail)
      apps/mobile/src/offline/driver-outbox-sync.ts:124,141 — vehicle-missing, delay-report
      apps/mobile/src/inspection/transport.ts:43,78,124,154,280 — five RAW fetch() calls,
          no AbortController and no `signal` anywhere in the file (grep: zero matches).
          These are the photo upload, damage post, damage delete, save and signature.
      apps/mobile/src/lib/operations.ts:124,152,180,201,252
  The amplifier:
      apps/mobile/src/offline/driver-outbox-sync.ts:76,257-266 — `activeRun` coalescing:
          every later caller is handed the SAME promise until it settles.
      apps/mobile/src/providers/offline-sync-provider.tsx — `running.current` does the same
          for the whole pass; the self-retry timer is armed only at the END of the pass
          (:332-340 region), and `setSyncFailures` is likewise only reached at the end.
      apps/mobile/src/offline/sync-isolation.ts:86-101 — runSyncQueue catches a THROW.
          It cannot catch a HANG; there is no timeout in the boundary.

Path:
  1. Truck-stop wifi / a captive portal / a half-open LTE bearer: expo-network reports
     isConnected true and isInternetReachable true, so runDriverOutboxSync's own offline
     check (driver-outbox-sync.ts:186-192) passes.
  2. The inspection queue runs FIRST (offline-sync-provider.tsx:196-232) and posts a photo
     through transport.ts:43. The socket is accepted and never answered.
  3. That await never settles. The pass never reaches the driver/trip/operations/PTI
     queues, never reaches invalidateAfterSyncPass, never calls setSyncFailures, and never
     arms retryTimer.
  4. `running.current` stays non-null forever, so every subsequent trigger — foreground,
     network-restored, the Sync button, the mount effect — coalesces into the dead promise.
  5. The app shows no banner (failures are published only at the end of a pass) and the
     queue summary keeps rendering "Waiting for signal. It is safe here until then."

Harm: for the rest of the process lifetime the driver's COD report, expense claims, PTI
submission, messages and workflow advances are undelivered while the app reports itself
healthy — the exact catastrophe sync-isolation.ts's header describes, reached through a
hang instead of a throw. Recovery requires a force-quit the driver has no reason to perform.
Dispatch sees a driver who "never arrived"; payroll never sees the claim.

Fix (minimal, correct):
  a. Move the deadline INTO apiRequest (lib/api.ts:92) rather than the wrapper, keeping
     apiRequestWithDeadline as an alias — the ios-network-source-contract gate pins the
     shape of the fetch call, and `signal` already rides in through `...init`, so this is
     the smallest change that covers workflow.ts:62, driver-outbox-sync.ts:124,141 and
     all of operations.ts at once.
  b. inspection/transport.ts: give the five raw fetches their own AbortController with an
     upload-appropriate deadline (they carry image bodies; 12s is too tight — pick one
     constant and name it).
  c. offline/sync-isolation.ts:86: race `work()` against a per-queue timeout so a hang
     costs one queue and still reports through onFailure. This is the layer whose stated
     contract is "a thrower costs only itself" — a hanger currently costs everything.
Named tests that must go red on the broken code:
  - apps/mobile/src/offline/sync-isolation.test.ts
      "a queue that HANGS costs only itself" (fake timers; work() returns a never-resolving
      promise; assert the failure is reported and the caller returns)
  - apps/mobile/src/lib/api.test.ts (new file, node env)
      "apiRequest aborts at the deadline" — today only the wrapper is covered.

Class: C-17 — the fix landed in the helper (apiRequestWithDeadline, with a full essay
justifying it) and never reached the consumers that actually run on a dead radio. C-49 is
the adjacent sibling: inspection/transport.ts is a replacement transport that reuses the
inner worker (fetch) and dropped the outer safety envelope.

--------------------------------------------------------------------------------

F3 [CONFIRMED] [P1] [C-43]
    `blockedAuthenticationKey` is WRITTEN by the driver outbox and the trip outbox and
    READ BY NOBODY. One 401 permanently kills a queued COD attestation or expense claim,
    and the test that looks like coverage asserts only the write.

Where:
  apps/mobile/src/offline/driver-outbox-sync.ts:219-235 — deferIntent writes
      blockedAuthenticationKey on 'authentication_required'.
  apps/mobile/src/offline/trip-outbox-sync.ts:128-140   — same write.
  The ONLY reader in the repo (grep over src, tests excluded):
      apps/mobile/src/inspection/command-repository.ts:35-36. The inspection store has a
      revival; the two outboxes that carry MONEY do not.
  apps/mobile/src/inspection/sync-contract.ts:337-353 — classifySyncFailure: 401 ->
      status 'blocked', errorCode 'authentication_required', nextAttemptAt null, stopRun true.
  apps/mobile/src/offline/driver-outbox-contract.ts:433-437 — the `active` filter is
      queued | retryable | needs_attention. 'blocked' can never be selected again.
  apps/mobile/src/offline/driver-outbox.ts:437-451 — clearDriverRefusalBackoff (the Sync
      button) explicitly skips anything that is not 'needs_attention'.
  apps/mobile/src/offline/driver-outbox-sync.test.ts:448-457 — the test is literally named
      "records which session a 401 blocked the intent under" and asserts
      blockedAuthenticationKey === 'session-1'. There is no companion revival test, because
      there is no revival. Suite runs green (22/22, verified).

Path:
  1. A COD report or expense claim is queued while the driver is out of signal.
  2. Any 401 reaches it — better-auth session expiry on a phone that has been offline,
     a server-side session revocation, the device-revocation step of somebody else's
     sign-out, or a sync pass racing signOut (the Better Auth Expo plugin clears the local
     cookie BEFORE /sign-out settles — app-provider.tsx:479-480 says so).
  3. deferIntent stores 'blocked' + the key. stopRun:true ends the pass.
  4. Re-authentication changes authenticationKey. The inspection store's commands are
     revived (command-repository.ts:27). The driver/trip intents are not — nothing reads
     their key, nextEligibleIntent will not select them, and the Sync button will not
     re-arm them.
  5. The intent sits in "Saved on this iPhone" forever showing the server's 401 text.

Harm: a driver's cash attestation for a delivered COD load is permanently unsent, so the
office has cash with no field report and the settlement review has no evidence row; an
expense claim is permanently unpaid. Only a driver who notices the stale card and re-files
by hand recovers, and re-filing a COD means re-attesting to cash they counted days ago.
The asymmetry is the tell: the same 401, on the same phone, in the same pass, heals the
inspection rail and kills the money rail.

Fix (minimal, correct): add driver-outbox and trip-outbox equivalents of
resumeAuthenticationCommands (same predicate: status 'blocked' AND errorCode
'authentication_required' AND blockedAuthenticationKey !== current key), and call them from
providers/sync-recoveries.ts:53-59 beside the inspection one. Scope them to the same user
per F1(c) — otherwise this fix makes F1 strictly worse by reviving the previous driver's
money intents automatically.
Named test that must go red on the broken code:
  - apps/mobile/src/offline/driver-outbox-sync.test.ts
      "revives an intent blocked under a previous session when the same user signs in again"

Class: C-43 — a field computed/persisted for a recovery that was never built, whose WRITE
is unit-tested, so it reads as coverage. C-32 adjacent (the gate is real and nothing can
reach it). Why our process missed it: the field name and the passing test both assert
intent, and the inspection store's identical field DOES have a reader, so a grep for the
symbol looks satisfied.

================================================================================
NOT FINDINGS (checked, correct — do not re-check)
================================================================================
- Exactly-once for expenses: filingKey rotates on SUCCESS only (expenses-screen.tsx:87,
  129-132), one requestId is minted per intent and kept across every retry, and the server
  dedupes under an advisory lock plus a partial unique index (expense-server.ts:197-200).
  Two claims filed back-to-back offline get distinct dedupe keys (driver-queue.ts:165-184).
- Money at the durable edge: assertDurableMoney (driver-outbox.ts:253-266) THROWS rather
  than coercing, and parseExpenseAmountCents (lib/expense-form.ts:53-65) refuses ambiguous
  commas instead of producing a 100x claim. Zero float math on the money screens — grep for
  `/100`, `*100`, `parseFloat`, `Math.round`, `Number(` across settlement-detail,
  driver-earnings, money, office-money and load-finance returns nothing.
- amendIntent's supersede-when-attempts>0 rule (driver-outbox.ts:200-231) is correct against
  CodCollection's upsert on (orgId, loadId): a late replay of a superseded report cannot
  re-apply a stale amount over the driver's correction.
- TanStack cache coherence and sign-out of the IN-MEMORY cache: every money key is namespaced
  by authenticationKey (lib/finance.ts:26-39, lib/settlements.ts:7-9), query-provider.tsx has
  no persister at all, and the post-pass fan-out invalidates all five finance roots together
  (sync-invalidation.ts:86-100). queryClient.clear() on sign-out is sufficient for that layer.
- Client gates are mirrors, not authority: expenses POST re-checks `expenses.submit`
  (route.ts:79), COD POST re-checks `cod.report`/`money.manage` (route.ts:118) plus the
  assignment (`not_assigned`), and role-navigation.ts:37-47 documents itself as a mirror
  whose only job is avoiding a guaranteed 403.
- Offline snapshot scoping: entries are keyed `${userId}:${orgId}:…` (app-provider.tsx:109,
  126), and cachedApiRequest serves the snapshot only on a transport failure, never on a
  401/403 (snapshot.ts:90-104). One actor's workspace cannot be served to another.
- Per-queue THROW isolation is real and correct (sync-isolation.ts:86-101) and its failures
  reach the driver as a banner. Only a hang escapes it — that is F2, not this.
