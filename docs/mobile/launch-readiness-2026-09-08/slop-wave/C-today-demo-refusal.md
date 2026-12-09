# Package C — Today, demo durability, refusal copy, the Sync control

Slop-fix wave 2026-09-08. Branch `mobile/slop-fixes-0908` in
`/Users/usaid/Developer/BillingClerk-wt/mobile-slop-0908`. Nothing committed.

## C1 — Demo durability (smoke findings 15 and 20; classifier verdict B)

**Root cause.** The demo's fixture state is `app-provider.tsx`'s
`demoLoadOverrides`, plain React state that starts EMPTY on every mount — that
emptiness IS the demo's reset to baseline. Five durable stores do not reset with
it: the driver outbox, the inspection session store, the PTI store, the trip
outbox and the operations outbox are SQLite documents that outlive the process.
`useDemoOutboxReset` purged exactly ONE of them (`purgeDemoDriverOutbox`).

So after a relaunch a still-queued `confirm-*-inspection` drains against a
fixture load with zero signatures: its `sign-inspection` sibling is already a
`done` tombstone, so `inspection/sync.ts`'s demo branch never re-fires
`onDemoSigned`, `demoWorkflowRefusal` answers `inspection_missing` forever, and
the chained `complete` behind it is refused from BEHIND (`invalid_state` →
`needs_attention`). The load is wedged with no path forward. C-48, one layer
deeper than the fix that named it.

**A second hole, found while fixing the first.** Every one of these documents is
keyed by the signed-in actor (`lib/actor-scope.ts`), and in demo that actor is
`demo-<role>` — it CHANGES when the tester switches roles on the More tab. The
mount-only purge therefore cleared the document of whichever role the build
started in (`owner`, the default) and never touched `demo-driver`'s, which is
the scope the entire driver journey writes. The hook now re-runs whenever the
bound scope changes, which is the same moment the role's fixture view resets.

**What changed.**
- `src/offline/driver-outbox.ts` — unchanged (its purge was already correct).
- `src/inspection/store.ts` — new `purgeDemoInspectionStore(isDemo)`.
- `src/pti/pti-store.ts` — new `purgeDemoPtiDrafts(isDemo)`.
- `src/offline/trip-outbox.ts` — new `purgeDemoTripOutbox(isDemo)`.
- `src/offline/operations-outbox.ts` — new `purgeDemoOperationsOutbox(isDemo)`.
- `src/providers/use-demo-outbox-reset.ts` — same name, same signature (the
  frozen `app-provider.tsx` needs no change); now runs all five through
  `purgeDemoDurableStores`, each settled independently so one store's refusal
  cannot cancel the other four, and re-fires on an actor-scope change.

**Proving tests.** `src/providers/use-demo-outbox-reset.test.ts`:
every purge returns 0 and leaves every document byte-identical when
`isDemo === false`; a scripted prior session (signed delivery session + `done`
sign tombstone + queued `confirm-workflow` + queued driver intent) is shown to
produce `inspection_missing` against the fixture BEFORE the purge and to leave
nothing that can refuse after it; re-walking the journey from the baseline
clears the refusal. `src/domain/demo-workflow.test.ts` adds the relaunch wedge
in engine terms, including the BEHIND `invalid_state` payload the chained
`complete` throws.

**The UNVERIFIED half, measured.** With NO relaunch, sign → `confirm-delivery-
inspection` → `complete` DOES advance the demo load: `workflow.state` reaches
`Completed`, `status` reaches `Delivered`, and `demoWorkflowRefusal` is null
(`demo-workflow.test.ts`, "a demo delivery, signed and completed in one
session"). So the engine does not refuse a correctly signed delivery in-session.
See "Uncertainty" below for what that leaves open about finding 15.

**How it reads now.** A demo relaunch starts from the fixture baseline in every
store, not one of five, so a load cannot inherit a refusal from work the reset
already undid.

## C2 — Demo PTI never changed Today (smoke finding 16)

**Root cause.** `demoPtiToday()` was a CONSTANT. A tester could answer all 49
checks, sign, see "Inspection logged", tap Done — and Today still read "49
checks · Due now", because nothing in demo ever recorded the submission.

**What changed.**
- `src/pti/pti-demo-fixtures.ts` — module-level demo PTI state (same shape and
  lifetime as `DemoLoadOverridesStore`: in memory, resets with the process),
  written by `recordDemoPtiSubmission`, read by `demoPtiToday()` and
  `demoPtiHistory()`; `resetDemoPti()` for tests.
- `src/pti/pti-sync.ts` — the demo branch of `executeCommand`'s
  `submit-inspection` calls it. That is the one place that knows the submission
  was accepted, never the screen that tapped Submit (C-4).
- `src/providers/sync-invalidation.ts` — P2 hardening: new `ptiRefreshRequired`.
  `ptiSynced` alone is the same C-31 proxy `refreshFinance` was fixed for (it
  counts only THIS device's sends, while the card is also changed by the office
  and by local midnight), so a perceivable trigger (mount / foreground / manual)
  now refetches the two PTI keys too, while the machine-driven triggers keep the
  narrow gate. `trigger` is optional on `SyncPassOutcome` and falls back to
  `refreshFinance`, so the frozen-by-another-package
  `offline-sync-provider.tsx` needs no change.

**Proving tests.** `src/pti/pti-demo-fixtures.test.ts` (baseline false → after a
`PreTrip` submit `today.preTrip.completed === true` with the inspection id, only
that half flips, history gains the row newest-first, all still schema-valid,
resets on `resetDemoPti`). `src/providers/sync-invalidation.test.ts`
(`ptiSynced: false` + `trigger: 'mount'` invalidates both PTI keys;
`store-change` does not; the five money keys still ship together or not at all).

**How it reads now.** Submitting a demo PTI flips the Today card and appears in
history; a mount or a Sync tap refetches the card even when this device sent
nothing.

## C3 — Refusal copy was direction-blind (classifier A-1, class C-44)

**Root cause.** `invalid_state` mapped to one sentence — "This load moved on
another device — refresh to see the next step", `audience: 'waiting'`. That
reason covers two OPPOSITE situations and only the payload's direction separates
them. From AHEAD the sentence is true; from BEHIND (an earlier command has not
sent yet) it is a false claim — the smoke run reproduced it on one install, one
simulator, no second device anywhere — and `audience: 'waiting'` mutes the one
person who could act.

**What changed.** `src/domain/refusal.ts`:
- `invalid_state` REMOVED from the static reason table, so no lookup keyed on
  the reason alone can answer it.
- New `refusalDirection` (`ahead` | `behind` | `unplaceable`) over the SHARED
  `workflowStateOrdinal`, new `refusalStatesFromDetail` (defensive, mirrors
  `actualStateFromDetail`), new `INVALID_STATE_COPY` keyed by direction:
  AHEAD → "This load already moved past this step", waiting;
  BEHIND/unplaceable → "This step is waiting on an earlier one to finish
  sending", driver-acts. `Cancelled` and an equal reading are `unplaceable` on
  purpose — the half that claims nothing about another device.
- `refusalCopy(reason)` is REPLACED by `refusalCopyFor(reason, detail)`. The
  second argument is required, not optional: that is the guard, because it is
  the payload every call site already stores beside the reason.
- Callers updated: `today-next-stop-contract.ts` (`refusalHeadline`, and
  `NextStopSyncCounts` grew a required `reasonDetail`),
  `inspection/stop-closeout-model.ts` (`refusalView` only — the rest of that
  file is package D1's), `components/driver-workflow-panel.tsx`.

**Proving tests.** `src/domain/refusal.test.ts` — AHEAD, BEHIND, Cancelled,
equal, unknown state name, empty payload and null payload; an explicit
"never says *device* unless AHEAD" sweep; and a source assertion that
`invalid_state` is absent from the static table.
`src/screens/today-next-stop-contract.test.ts` asserts the same two directions
through the card's own line.

**How it reads now.** A driver whose own earlier command has not sent yet is
told the step is waiting on an earlier one, and is treated as someone who can
act. "Another device" is said only when the load genuinely moved ahead.

## C4 — The Sync / Try again control gave zero feedback (classifier A-2)

**Root cause.** Both call sites did `void retryNow(load.id)` and consumed
nothing. The pass ran, the refusal came straight back, the identical banner
re-rendered — so a repeated refusal was byte-identical to a dead button. The
smoke run recorded exactly that: "tapped Sync: NOTHING happens ... confirmed
dead/inert control", on a control that was in fact running.

**What changed.**
- `src/screens/today-next-stop-contract.ts` — `RetryPhase` and the pure
  `retryFeedbackLine({ phase, headline })`: idle → nothing, pending → "Sending…",
  settled → "Still refused — <headline>" or "Sent". `refusalHeadline` is now
  exported so the settled line quotes the SAME sentence the honest-state line
  does.
- `src/screens/today-next-stop.tsx` — awaits `retryNow` into `retryPhase`; the
  headline is read at RENDER from the current summary, never captured before the
  await (C-4).
- `src/components/driver-workflow-panel.tsx` — same state machine; the button
  reads "Syncing…" and is disabled while in flight, with
  `accessibilityState={{ busy }}`.

**Proving tests.** `today-next-stop-contract.test.ts` (four phases + "quotes the
same headline"). Guard in `src/screens/today-next-stop.guard.test.ts`: no
`void retryNow(` at either owned call site, an `await retryNow(` present, and
the awaited result becoming state. `stop-closeout-screen.tsx` still fires and
forgets; it belongs to another package in this wave and the guard names it as
the one documented exemption.

**How it reads now.** Pressing Sync says "Sending…", then either "Sent" or
"Still refused — <the reason>". The control can no longer be mistaken for dead.

## C5 — Today instrument

(a) **"Report problem" DELETED** (`today-next-stop.tsx`). It pushed the SAME
route as the primary "Open stop" and was the app's only underlined text.
`NEXT_STOP_COPY.reportProblem` removed. There is no problem/delay sheet to wire
it to: `queueDelayReport` (`offline-sync-context-contract.ts`) and `setLoadDelay`
(`app-context-contract.ts`) are durable paths with ZERO UI callers anywhere in
`src/screens` or `src/components` — measured by grep. **Owner item:** the driver
has no way to report a delay in this build; the plumbing exists and the surface
does not.

(b) **The blocker line is a signal now.** "A vehicle on this load still needs its
inspection" rendered in plain instrument ink between the facility hours and the
primary — the same weight as "Dealer receiving closes at 5:00 PM", for the one
line that says the driver cannot proceed. It now renders through
`containerFor(field, 'warning')` as a dot + sentence directly above the primary,
separated by `sectionGap` (spec §4: amber = needs you now). The retry line and
the error line use the same component, so the card has one exception idiom.

(c) **Badge tone.** `today-screen.tsx` passed `badgeLabel` with no `badgeTone`,
and `ScreenIdentityHeader` defaults that prop to `'success'` — so "Off duty" and
"On route" drew the same green dot as "Available". Label and tone are now decided
together in the new `src/screens/today-screen-contract.ts`
(`driverAvailabilityBadge`), tested in `today-screen-contract.test.ts`.

(d) **Bottom clearance — NO CHANGE NEEDED.** `driverStyles.content` already
carries `paddingBottom: mobileLayout.bottomClearance`; the screenshot shows the
normal mid-scroll state, not a clipped end of list. A regression pin was added to
the Today guard so it stays that way.

**Proving tests.** `src/screens/today-next-stop.guard.test.ts` (blocker drawn
through `containerFor(field, 'warning')`, `<BlockerLine` above `<FieldAction`,
`reportProblem` gone, `badgeTone` supplied, bottom clearance present) and
`src/screens/today-screen-contract.test.ts`.

## C6 — Demo fixtures coherence (smoke findings 5, 6, 7; classifier B)

**Root cause.** `demoActivityEvents(loadId)` used its argument for exactly one
thing — the row ids. Every visible string was a constant, so BC-10476
(Baltimore → Charlotte, driver Nina Alvarez, still `Assigned` with nothing
signed) rendered BC-10482's feed verbatim: "Pickup inspection signed / No
exceptions noted — Marcus Reed" and "Gate 4 confirmed for pickup", a gate that
belongs to a Manheim auction on another lane. The detail screen therefore
contradicted itself in one scroll (Movement "Evidence due" vs Activity "signed")
AND contradicted the Dispatch list, which credits BC-10476 to a different
driver.

**What changed.**
- New `src/domain/fixtures-activity.ts` — generates each feed from the load's
  own lane, driver, notes/delay reason and PHASE. A "Pickup inspection signed"
  row is emitted only when that load's own inspection actually carries a
  `pickupSignedAt`; the actor on every driver-side row is the load's own
  `driver.name`; the dispatch message quotes the load's own `pickupNotes` or
  delay reason. A load the fixture does not know gets an EMPTY feed, never
  another load's history.
- `src/domain/fixtures.ts` — `demoActivityEvents(loadId)` keeps its signature
  (`lib/operations.ts` calls it with an id) and delegates. Split at the ceiling:
  the file went 563 → 551 rather than past 600.
- New `src/domain/fixtures-drivers.ts` — `visibleDemoDrivers(role)`, built FROM
  `demoLoads` + `demoTeam` so the roster cannot disagree with the loads it is
  derived from. Deliberately NOT re-exported from `fixtures.ts`: it imports
  `demoLoads`, and a re-export would close an import cycle.

**Proving tests.** `src/domain/fixtures-activity.test.ts` — no two loads share
an entry string (compared on the whole rendered sentence, not the id, because
the ids were already unique while every word was identical); every driver-side
entry's named actor equals that load's `driverName`; no feed claims a signature
its own inspection does not carry; no feed quotes another load's origin or
destination; the id-keyed entry point returns the same rows. Plus the
`visibleDemoDrivers` roster tests.

**Smoke finding 5 (Team shows 0 drivers) is NOT wired.** `app-provider.tsx`
forces `drivers` to `[]` in demo (~line 218) and that file is FROZEN for this
wave. **Wiring it is a one-line change in the frozen file for the owner's
re-pin:** replace `demoEnabled ? [] : ...` with
`demoEnabled ? visibleDemoDrivers(demoRole) : ...`, importing from
`@/domain/fixtures-drivers`. The roster and its tests are ready.

**How it reads now.** Each demo load's Activity section describes that load —
its own lane, its own driver, and only the steps it has actually taken.

## Gates

Run from `apps/mobile` on the shared worktree, logs in the session scratchpad
(`gatesC/`), each `EXIT=` grepped from its own log. Table records the FINAL run;
the tree contains four other packages' in-flight edits.

| Gate | Command | EXIT | Note |
| --- | --- | --- | --- |
| typecheck | `npx tsc --noEmit` | 0 | |
| lint | `npx eslint .` | 0 | Final run clean. An earlier run was red on `src/screens/operations-screen.tsx:81` (`react-hooks/set-state-in-effect`) — a sibling's in-flight edit, not this package's file — and the sibling has since fixed it. One warning remains, also a sibling's: an unused import in `stop-workspace-contract.test.ts`. Zero findings in any file this package touched. |
| tests | `npx vitest run` | 0 | 176 files, 3127 tests passed |
| LOC ceiling | `node scripts/check-loc.mjs` | 0 | 510 files, max 600; `fixtures.ts` 563 → 551, `driver-workflow-panel.tsx` 552 → 583 |
| brand tokens | `node scripts/sync-brand-tokens.mjs --check` | 0 | |

**Guard falsification.** The retry guard was replayed against `HEAD`'s sources
to prove it is not vacuous: the old `driver-workflow-panel.tsx` trips the
`void retryNow(` assertion, and the old `today-next-stop.tsx` — which already
awaited, but consumed nothing — trips the `setRetryPhase('pending')` assertion.
Both halves are load-bearing.

## Demo-only vs production-visible

- **Demo-only:** C1 in full (every purge is unreachable when `isDemo` is false,
  asserted); C2's fixture state (`pti-demo-fixtures.ts`, and the demo branch in
  `pti-sync.ts`); C6.
- **Production-visible:** C3 (the refusal copy is what a real driver reads on a
  real refusal — the server sends the same `invalid_state` payload the demo
  engine mirrors); C4 (both call sites are the real ones); C5 (a), (b), (c);
  and C2's `sync-invalidation.ts` half, which changes when a live install
  refetches the PTI card.

## What a Simulator re-shoot must show

1. **The delivery journey advancing.** Driver → Today → Arrived → Open stop →
   photos → sign → feedback → Complete delivery: Today must NOT come back with
   "A vehicle on this load still needs its inspection", and the route queue's
   step 1 must no longer read "Complete delivery inspection · Raleigh, NC".
2. **PTI Today flipping after submit.** Complete and sign the pre-trip, tap
   Done: the Today card must stop reading "49 checks · Due now", and
   "View inspection history" must list the just-submitted row first.
3. **A relaunch not wedging a load.** Terminate the app mid-stop, relaunch,
   switch to the Driver role: the load must be back at its fixture baseline and
   tappable, never "This load moved on another device ... retrying on its own".
4. **The refusal words.** Any refusal reached from BEHIND must read "This step
   is waiting on an earlier one to finish sending" — the phrase "another
   device" must not appear anywhere in a single-device run.
5. **The Sync control.** Pressing Sync / Try again must show "Sending…" and then
   "Sent" or "Still refused — <reason>".
6. **The badge.** Set the driver Off duty on the More tab: the Today badge dot
   must not be green.

## Uncertainty for Codex

- **Finding 15's in-session half is not fully explained.** Measured: the demo
  engine, driven directly, advances a correctly signed delivery all the way to
  `Delivered` with no relaunch. So the engine is not refusing signed work. The
  mechanism I could reproduce in a test is the durable one (a queued confirm
  outliving the signature that satisfied it), which C1 removes. Whether the
  smoke run's in-session occurrence was that same durable state carried from an
  earlier attempt in the same install, or a distinct sequencing bug between
  `sign-inspection` completing and `confirm-workflow` draining, needs a
  Simulator re-shoot to settle. Item 1 above is the measurement.
- **`docs/DEFECT_LOG.md` was NOT appended.** Five builders share this checkout
  and that file is not in any package's set; the new instances this package
  found belong in it and are listed here for Codex: the C-44 `invalid_state`
  false "another device" claim, the C-48 half-reset (four of five durable demo
  stores), the actor-scope-keyed purge that cleared the wrong role's document,
  the constant demo activity feed, and the promise-dropping retry control.
- **`stop-closeout-screen.tsx` still calls `void retryNow(load.id)`** — same
  dead-control class, another package's file this wave. Named in the guard's
  exemption set.
- **`pti-sync.ts` is not in this package's file list.** The two-line demo-branch
  edit there was unavoidable (it is the only place that knows a demo submission
  was accepted); the recording logic itself lives in `pti-demo-fixtures.ts`.
- **Orphaned demo photo files.** `purgeDemoInspectionStore` clears the documents,
  not the files those sessions wrote (`discardSessionFiles` lives in
  `repository.ts`). Harmless — they accumulate slowly in a demo build only — but
  it is a known residue.

## Files touched (complete)

Modified:
- `apps/mobile/src/domain/refusal.ts`
- `apps/mobile/src/domain/refusal.test.ts`
- `apps/mobile/src/domain/demo-workflow.test.ts`
- `apps/mobile/src/domain/fixtures.ts`
- `apps/mobile/src/domain/fixtures.test.ts`
- `apps/mobile/src/screens/today-screen.tsx`
- `apps/mobile/src/screens/today-next-stop.tsx`
- `apps/mobile/src/screens/today-next-stop-contract.ts`
- `apps/mobile/src/screens/today-next-stop-contract.test.ts`
- `apps/mobile/src/screens/today-next-stop.guard.test.ts`
- `apps/mobile/src/components/driver-workflow-panel.tsx`
- `apps/mobile/src/inspection/stop-closeout-model.ts` (ONLY the `refusalView`
  copy call — one import line and one call site; package D1 owns the rest and is
  also editing this file)
- `apps/mobile/src/inspection/store.ts` (purge only)
- `apps/mobile/src/pti/pti-store.ts` (purge only)
- `apps/mobile/src/pti/pti-demo-fixtures.ts`
- `apps/mobile/src/pti/pti-demo-fixtures.test.ts`
- `apps/mobile/src/pti/pti-sync.ts` (the demo `submit-inspection` branch only —
  NOT in this package's assigned list; see Uncertainty)
- `apps/mobile/src/offline/trip-outbox.ts` (purge only)
- `apps/mobile/src/offline/operations-outbox.ts` (purge only)
- `apps/mobile/src/providers/use-demo-outbox-reset.ts`
- `apps/mobile/src/providers/sync-invalidation.ts`

Added:
- `apps/mobile/src/domain/fixtures-activity.ts`
- `apps/mobile/src/domain/fixtures-activity.test.ts`
- `apps/mobile/src/domain/fixtures-drivers.ts`
- `apps/mobile/src/screens/today-screen-contract.ts`
- `apps/mobile/src/screens/today-screen-contract.test.ts`
- `apps/mobile/src/providers/use-demo-outbox-reset.test.ts`
- `apps/mobile/src/providers/sync-invalidation.test.ts`
- `docs/mobile/launch-readiness-2026-09-08/slop-wave/C-today-demo-refusal.md`

Not touched: every frozen file, `app-provider.tsx`,
`src/screens/stop-closeout-screen.tsx`, `src/providers/offline-sync-provider.tsx`.

## Defect-log classes checked

- **C-44** (a refusal classified by NAME when only its DIRECTION decides whether
  a retry can help) — C3 is the whole item; the direction-aware selector plus a
  required-evidence signature is the standing prevention.
- **C-4** (cache coherence) — the retry settled line is read from the CURRENT
  summary at render, never from a pre-await snapshot; `ptiRefreshRequired`
  widens the PTI invalidation off a perceivable trigger instead of a device-local
  proxy; the demo PTI state is written by the sync path, not by the Submit tap.
- **C-48** (a durable marker outliving the state it guards) — C1, five stores
  instead of one, and re-fired on an actor-scope change.
- **C-2** (display-only guard) — the blocker line is drawn as a signal but the
  gate behind it is unchanged and still server/engine-enforced.
- **C-31** (a proxy read as proof) — named in `ptiRefreshRequired` and in the
  activity generator, which now refuses to state a signature nobody produced.
- **C-8** — `refusal.ts` gained exactly one import, the shared workflow contract
  (constants/types/pure functions, zero server imports).
