ADVERSARIAL "PRODUCTION HARM" REVIEW — mobile/launch-readiness-0908 (754df038..ff6eaa51)
Lens: what reaches a driver, a legal record, or a money rail that did not before.
Iron Law: every claim carries file:line. CONFIRMED = traced end to end in this tree. PLAUSIBLE = the code
permits it; I did not observe it on a running build.

VERDICT: SHIP WITH FIXES — no gate, no money amount, and no legal-evidence rail changed semantics; the one
money-adjacent regression is a LABEL (F1) that can attribute a multi-load trip's pay to a single load number,
and it is untested.

================================================================================
FINDINGS (ranked)
================================================================================

F1 [CONFIRMED] [P1] [C-31 · proxy signal read as proof; C-5-adjacent trust boundary]
    A Trip earning row is labeled with ONE load number while the amount is the WHOLE trip's pay
    Where: apps/mobile/src/screens/driver-earnings-contract.ts:47-49 (tripReference), :61 (label)
    Path:  `LatestSettlementStatement.tripRows[n].loads` is an ARRAY and the app knows it —
           apps/mobile/src/screens/settlement-detail-contract.ts:74-76 renders "N loads" and joins EVERY
           load number into `loadsLine`. `driverEarningsLineItems` labels the same row
           `Trip ${trip.loads[0].loadNumber}` and pairs it with `trip.driverEarningCents`, the whole
           trip's earnings. On a 3-load trip the driver reads "Trip BC-10482 · $840.00" for money that
           also covers BC-10490 and BC-10501.
    Harm:  the same human token "BC-10482" names a LOAD elsewhere in the app with its own, smaller
           driver pay (apps/mobile/src/screens/operations-screen.tsx:211-215 passes `driverPayCents` as
           that load's money). A driver reconciling pay per load reads a trip total as one load's pay and
           disputes the wrong number; the office reading the same screen sees an amount that matches no
           load record. The commit message for the change ("so a driver can find the same job on either
           screen") is exactly the confusion it creates when a trip is not 1:1 with a load.
    Fix:   keep `trip.tripNumber` as the label, or emit `BC-10482 +2 more` when `trip.loads.length > 1`.
    Test that should redden: apps/mobile/src/screens/driver-earnings-contract.test.ts:125 — today it
           covers only the 1-load case (:127) and the 0-load fallback (:134). Add a 2-load trip and
           assert the label does not claim a single load.

F2 [CONFIRMED] [P2] [C-12 · generated build artifact diverges from release configuration]
    Nothing asserts the release runtime contract actually disables demo — and this wave widened what
    demo mode fabricates to include MONEY
    Where: apps/mobile/src/lib/runtime-modes.ts:4-12; app.json `expo.extra.releaseRuntimeContract`;
           apps/mobile/src/brand/identity.test.ts:67
    Path:  `resolveMobileRuntimeModes` (apps/mobile/src/lib/runtime-mode-contract.ts:36-48) returns
           `demoMode: signedContract.demoMode === true`. app.json today has `demoMode: false`, so Release
           is safe AS SHIPPED — I verified the value. But the only test that reads that object asserts
           `.version` and nothing else (identity.test.ts:67). After this wave, a true value additionally
           makes `fetchCodPrompt` return a FIXTURE instead of calling the server
           (apps/mobile/src/lib/finance.ts:186-190) and makes `useOperations` return fixture
           conversations, fixture activity, an empty exceptions list and a fabricated
           `{queued:false, messageId}` send receipt (apps/mobile/src/lib/operations.ts:302-333, 235-265).
    Harm:  one config flip or an app.config override ships a fabricated cash-on-delivery amount and
           fabricated message-delivery receipts to a real account, and CI stays green.
    Fix:   extend identity.test.ts (or add a runtime-mode-contract case) to assert app.json's
           releaseRuntimeContract has demoMode === false && cameraPreview === false && phase5Qa === false.
    Test that should redden: apps/mobile/src/brand/identity.test.ts — flip demoMode in a fixture copy of
           app.json and the suite must fail.

F3 [PLAUSIBLE] [P2] [C-31 · proxy read as proof; C-2 · UI shows a state the server does not enforce]
    "Signed on this device, not sent yet" can convert a driver-ACTS refusal into a wait-for-sync one
    Where: apps/mobile/src/inspection/stop-closeout-model.ts:335-345 (isSyncPending), :349-351 (headline),
           :353 (audience 'waiting'); apps/mobile/src/domain/stop.ts:240-253, 261-274 (awaiting)
    Path:  `isSyncPending` = reason ∈ {inspection_missing, inspection_unsigned} AND
           `accountability.awaiting.length === 0` AND `locallyAccounted > 0`. The second half is honest —
           `locallyAccountedVehicleIds` keys strictly on `finishQueuedAt`
           (apps/mobile/src/inspection/closeout-repository.ts:59-83), so "signed on this device" is never
           invented. The FIRST half is not a server fact: `awaiting` is computed from this phone's copy of
           `load.vehicles`, and a vehicle is dropped from it when the cached payload shows it signed
           (`isVehicleSigned` off `load.inspections`) or waived (stop.ts:261-274). On a stale offline
           snapshot, or a waiver the server has not accepted, `awaiting` empties while the server still
           refuses. Separately, the legacy branch (stop.ts:240-253) returns `awaiting: []`
           UNCONDITIONALLY for any load whose mobile payload carries zero vehicle rows, satisfying half the
           predicate by construction.
    Harm:  the driver is shown an info-toned "sync to complete" (rendered `tone="info"` at
           apps/mobile/src/screens/stop-closeout-screen.tsx:253) and walks away from a stop where a vehicle
           genuinely still needs inspecting or signing. The retry then fails forever.
    Fix:   gate `isSyncPending` on total coverage — `accountability.confirmed + locallyAccounted ===
           accountability.total` — or intersect against the vehicles the refusal's `detail` names.
    Test that should redden: apps/mobile/src/inspection/stop-closeout-model.test.ts — a case where
           `awaiting` is empty only because a vehicle is waived (or cached-signed) and the server refuses
           `inspection_missing`; assert the headline stays the server's, not `signedNotSent`.

F4 [CONFIRMED] [P2] [C-59 · distinct outcomes collapsed, surface renders nothing]
    The wedged banner suppresses the offline banner, removing the only retry affordance in the state
    that most needs it
    Where: apps/mobile/src/components/app-gate-contract.ts:16-29; apps/mobile/src/components/app-gate.tsx:72-110
    Path:  `resolveGateBanner` returns the wedged banner with `pressable: false` whenever `wedged` is
           truthy and never looks at `usingOfflineData` again. At 754df038 the two banners STACKED —
           the base app-gate rendered `wedged ? … : null` and, separately, `usingOfflineData ?
           <FieldPressable onPress={refresh}> : null`.
    Harm:  a driver who is both offline and wedged now sees a store-failure sentence with no "you are
           offline" fact and no retry control. The wedge usually cannot clear without a network, and the
           control that reconnects is gone. (The direction the brief worried about is safe: a wedge is
           never hidden behind the offline banner — precedence runs the correct way.)
    Fix:   keep one banner, but make it pressable and append the offline clause when both are true.
    Test that should redden: apps/mobile/src/components/app-gate-contract.test.ts — add "wedged AND
           offline" asserting `pressable === true` and a message naming both.

F5 [CONFIRMED] [P2] [C-2-adjacent · a control drawn as available that is not]
    "Try again" on a refused stop looks tappable while busy and silently swallows the tap
    Where: apps/mobile/src/screens/stop-closeout-screen.tsx:262-270; apps/mobile/src/design/action-row.tsx:15-36
    Path:  the old control was `<FieldAction disabled={busy} label="Try again" …>`; the replacement is
           `<ActionRow onPress={() => { if (!busy) void retryNow(load.id); }} title="Try again" />`.
           `ActionRow` has no `disabled` prop, no dimmed state, and sets no `accessibilityState`
           (action-row.tsx:41-48) — so during a retry the row is fully enabled to sight and to VoiceOver.
    Harm:  on the one screen where the driver is already blocked, a dead tap reads as a frozen app;
           VoiceOver announces an actionable button that does nothing. This is the only busy-guarded
           ActionRow in the tree, so the fix is small.
    Fix:   give ActionRow a `disabled` prop that dims and sets `accessibilityState={{disabled}}`, pass `busy`.
    Test that should redden: a contract-level assertion in apps/mobile/src/components/signal-tone.guard.test.ts
           (or a new action-row guard) that every ActionRow whose handler is conditionally inert declares
           `disabled`.

F6 [PLAUSIBLE] [P2] [C-59 · an outcome collapsed into a quieter one]
    A superseded original whose upload FAILED now reads a quiet "Replaced" instead of "Upload failed"
    Where: apps/mobile/src/inspection/inspection-review-contract.ts:170-176 (evidenceTilePresentationFor
           short-circuits on `isSupersededEvidence` before ever consulting the QueueStatus);
           apps/mobile/src/screens/inspection-review-evidence-grid.tsx:41
    Path:  a re-pick into the same angle marks every earlier item for that angle superseded regardless of
           its status, so a 'failed'/'blocked' original loses its amber mark.
    Mitigation (why P2, not P1): the same screen counts failed/blocked COMMANDS independently
           (apps/mobile/src/screens/inspection-screen.tsx:207-212, rendered :522-528), and a superseded
           photo keeps its own upload command — `supersededAt` is only ever written for `confirm-workflow`
           commands (apps/mobile/src/inspection/command-repository.ts:214-230), never for uploads. The
           failure is still announced, just not on the tile that owns it.
    Fix:   `if (isSuperseded && status !== 'failed' && status !== 'blocked')`.
    Test that should redden: apps/mobile/src/inspection/inspection-review-contract.test.ts — a superseded
           item with status 'failed' must still return emphasis 'attention'.

F7 [PLAUSIBLE] [P2] [C-26 · a guard that refuses ships without the path that satisfies it]
    A permanently blocked command means a driver can NEVER sign out — the honest UX consequence
    Where: apps/mobile/src/providers/workspace-switch-gate.ts:26-28, 68-77;
           apps/mobile/src/providers/sign-out-sequence.ts:41
    Path:  the backlog counts every inspection command with `status !== 'done' && supersededAt === null`.
           'blocked' is terminal for an inspection command. Heals exist for specific causes — http_413
           oversize (apps/mobile/src/inspection/oversized-upload-recovery.ts:293), a 401 revival
           (apps/mobile/src/inspection/auth-resume.ts:70), a superseded confirm
           (command-repository.ts:214) — but a generic server refusal the driver cannot satisfy (the car
           has left the yard, so the missing angle can never be captured) leaves the command blocked
           forever, and `assertSignOutSafe` then refuses every sign-out AND every workspace switch.
    Harm:  on a shared phone the device is stuck signed in as that driver — precisely the
           next-driver-drains-the-previous-driver's-outbox privacy failure the gate was built to prevent,
           reached from the other side. Predates this wave (2352c9ae) and is unchanged by it; flagging it
           because the new More-screen ActionRow is now the surface that reports it.
    Fix:   an explicit, attributed "discard N unsendable items" affordance behind the refusal message, or
           exclude terminally-blocked commands from the count once a driver has acknowledged them.
    Test that should redden: apps/mobile/src/providers/sign-out-sequence.test.ts — a backlog of exactly one
           terminally-blocked command with no heal path must have SOME route to a completed sign-out.

================================================================================
NOT FINDINGS — verified correct
================================================================================
- The sign/finish gate is untouched. `finish-contract.ts` has a ZERO-line diff across 754df038..ff6eaa51;
  the gate is `canProceedToSign` / `canFinish` over `PHOTO_ANGLES.every(a => covered.includes(a))`
  (src/lib/tma/core/capture-flow.ts:201-232), and `requiredPhotoCoverage` is display-only, consumed once at
  apps/mobile/src/screens/inspection-step-content.tsx:288. Dedup makes the DISPLAYED count stricter
  (≤ evidence.length), never looser — a driver cannot sign with fewer than eight angles.
- "Replaced" removes nothing from the legal record. The item stays in `session.evidence`, keeps its own
  upload command (no supersede path for uploads, command-repository.ts:214-230), the wire still carries its
  angle (apps/mobile/src/inspection/transport.ts:107-109), and the server counts DISTINCT angles across all
  photos (src/lib/mobile/inspection-gate.ts:184). The label changes the tally and the tile, not the record.
- `refusalHeadline` never hides a refusal. `refusalCopy(reason)?.headline ?? reasonError`
  (apps/mobile/src/screens/today-next-stop-contract.ts:147-149) with a "Needs attention" floor at :169-176.
  The `driver-acts`/`waiting` audience is not consulted in `nextStopSyncLine` at all, so no refusal is
  filtered by audience; the change only stops a snake_case code reaching the driver.
- No stale headline. The line is gated on `counts.blocked` / `counts.needsAttention`
  (today-next-stop-contract.ts:169-176), both of which go to zero when the refusal clears; the summary is
  also cleared outright when no actor is bound (use-offline-queue-summary.ts:32-44).
- The demo store is demo-only and production `executeWorkflow` is untouched: `if (!demoEnabled) { await
  workflowMutation.mutateAsync(…); return; }` (apps/mobile/src/providers/app-provider.tsx:356-360).
  `demoLoadWithOverrides` is only reached after that return; every other demo writer early-returns or
  throws when `!demoEnabled` (:350 recordDemoSignature, :383 assignDriver, :390-403 reportVehicleMissing),
  and the `loads` memo applies overrides only under `demoEnabled` (:203-211).
- The Release demo short-circuits are dead code on a real account: `__DEV__` false plus app.json's contract
  yields `demoMode: false` (runtime-modes.ts:4-12 + runtime-mode-contract.ts:29-48). The `!demoEnabled`
  term added to `useOperations`'s `enabled` (operations.ts:44) and to `useLoadOperationsActivity`
  (operations.ts:310) is therefore a no-op in production — NO role lost a query it previously had. The
  `!isDemo` on the COD query (stop-closeout-screen.tsx:82) is likewise a no-op in Release, since
  `isDemo === demoEnabled` (app-provider.tsx:504). `demoCodPrompt` is imported into a production module but
  is unreachable there (finance.ts:186-190) — see F2 for the residual config risk.
- Role navigation: `more` is visible for every role (role-navigation.ts:88), so no role ends with zero
  tabs. `initialTabForRole` walks TAB_BAR_ORDER filtered by the same visibility rule the tab bar renders
  (:112-134), landing a dispatcher on `operations`; `index.tsx` renders null until `isReady`, so nothing
  redirects through the placeholder role. A deep link to a hidden route still renders that screen's own
  no-access card (`moneyAccessForRole` null case, :19-34).
- Load-row money rails unchanged: `money={profile.role === 'driver' ? item.driverPayCents :
  item.grossRateCents}` at operations-screen.tsx:211-215, byte-identical to 754df038:202-208.
  `showMoney` still defaults true, still only two callers.
- `delayReason` is NOT new exposure to a driver: base `LoadVehicleRow` already rendered it verbatim in an
  amber exception band (754df038:apps/mobile/src/design/operational-components.tsx:72-85). `loadExceptionWord`
  (load-row-contract.ts:66-72) shows the same string, verbatim, in the row's new grammar.
- Settlement money rails unchanged: the driver rail is `trip.driverEarningCents` and gross is a separately
  labeled sub-line (settlement-detail-contract.ts:77-79; settlement-detail-screen.tsx:206-207 renders
  `trailing=earningCents`, `trailingSub="gross …"`). Every amount passes `cents()`, which THROWS on a
  non-safe-integer (apps/mobile/src/domain/format.ts:22-25) — no `|| 0` coercion (C-5 clean).
- The sign-out refusal is surfaced verbatim: `runSignOut` asserts FIRST, before registration or session is
  touched (sign-out-sequence.ts:41), and more-screen.tsx:56-61 alerts `cause.message` unmodified —
  "Sync or resolve N saved items before signing out."
- App-gate precedence runs the safe way: a wedged queue always wins over plain offline
  (app-gate-contract.ts:19-21), and the non-pressable branch keeps `accessibilityRole="alert"`
  (app-gate.tsx:95-96), so VoiceOver still announces a wedge. Only the reverse direction has a cost — F4.

Tests run (all green, unmodified): stop-closeout-model.test.ts, inspection-review-contract.test.ts,
driver-earnings-contract.test.ts, app-gate-contract.test.ts, role-navigation.test.ts — 101 passed.
