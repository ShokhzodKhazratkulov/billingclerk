# D1 — stop screen, closeout, feedback sheet (slop-fix wave, 2026-09-08)

Worktree `/Users/usaid/Developer/BillingClerk-wt/mobile-slop-0908`, branch
`mobile/slop-fixes-0908`. Nothing committed, nothing staged.

## Items

### D1-1 — four components narrated "not sent" on one screen
**Root cause.** Custody of the evidence had four independent narrators on the
closeout (`VehicleProgressStrip`'s `capacityLabel`, two `summaryLines` in the
card, the info banner) and three on the stop screen (the strip, the row's
`onDevice` label carrying the device noun, the photo line's "on this iPhone").
Each was individually defensible; nothing owned the sentence.

**Changed.** One composer, `stopAccountabilitySentence(accountability,
deviceName)` in the new `src/screens/stop-workspace-copy.ts`, produces
`0 of 1 confirmed by the office · 1 saved on this iPhone` (+ `· 1 released by
dispatch` when the office released a car). Both models expose it as
`accountabilityLine`; both screens draw it as the one muted line under the
identity header. Deleted: the progress strip from both stop screens, the
closeout's `summaryLines` (and `STOP_CLOSEOUT_COPY.confirmed/onDevice/released`
with them), the device noun on the row state word, and "on this iPhone" from
the row's photo line. The two authorities stay separate clauses and are still
never summed — `stopAccountability` remains the only arithmetic.

**Proving tests.** `stop-workspace-contract.test.ts` "states the two
authorities as two clauses of one sentence" / "keeps a released vehicle in its
own clause"; `stop-closeout-model.test.ts` "says the sync fact ONCE — the model
exposes no second copy of it" (counts the occurrences of the phrase across the
whole model); both screen guards assert the strip is gone and the line is drawn
exactly once.

**Reads now.** `Raleigh, NC` / `Jul 25 · 2150 Capital Boulevard…` /
`0 of 1 confirmed by the office · 1 saved on this iPhone` — then the work.

### D1-2 — blue date pill on the closeout header
**Root cause.** `stop-closeout-screen.tsx` passed `badgeLabel={identity.dayLabel}
badgeTone="action"`: the literal "blue date dot" spec §4 forbids, on the screen
whose sibling had already fixed it.

**Changed.** Badge deleted. The day is meta text ahead of the address through
`stopIdentityMeta(identity)` — one shared composer, so the two stop surfaces
cannot order the same two facts differently.

**Proving test.** `stop-closeout-screen.guard.test.ts` "never draws the date as
a badge (spec §4: no blue date dot)".

### D1-3 — "Open" badge, "NOT INSPECTED" overline, duplicate eyebrow
**Root cause.** The trailing badge said "Open" on every open stop forever
(naming no exception, spec §0); the row's state went through
`StatusIndicator`, whose label style is `textTransform: 'uppercase'`, so the
quietest fact on the screen shouted; and the eyebrow "DELIVERY STOP" restated
the native title "This stop" on a pushed screen (spec §1).

**Changed.** `StopWorkspaceModel.headerBadge` is `'Done'` only when the stop is
terminal, else `null`. `eyebrow=""`. In `stop-vehicle-row.tsx` an ordinary
state (confirmed / not sent / not inspected / released) is a muted word in the
meta stack; only a real exception (`danger`/`warning`) keeps the compact filled
tag, which is what spec §0 permits a badge for.

**Cross-package note.** The uppercase came from `StatusIndicator`'s own label
style (`statusText`, an ad-hoc 10/800 uppercase micro-role in
`src/design/mobile-components.tsx`), not from this row. Package A retired that
role in the same tree (their A3 item: `statusText` is now
`mobileTypography.meta`), so the row keeps the dot + word idiom the item asked
for and the word arrives sentence-cased from the contract. **This half of D1-3
depends on package A's `mobile-components.tsx` change landing with mine** — if
A3 is dropped, "NOT INSPECTED" returns.

**Proving tests.** guard: "wears a badge only when it names a real exception",
"opens the body with the object, not an overline restating the header";
contract: "wears no badge on an ordinary open stop, and 'Done' on a finished
one", "states one state WORD per row, with no device noun hanging off it".

### D1-4 — two stacked full-width slabs at the decision point
**Root cause.** The closeout footer rendered `FieldAction disabled=…`
unconditionally, so a live blue "Start first vehicle" sat above a dead grey
"Complete delivery" of identical size (spec §5).

**Changed.** While the gate is shut the footer is the REASON LINE only — the
best half of the pattern, kept verbatim. The slab returns when
`model.closeout.enabled`; at that point `resolvePrimaryAction` has already
returned `none` (nothing is awaiting), so "Complete delivery" is the screen's
sole primary.

**Proving test.** guard: "never stacks two full-width slabs at the decision
point (spec §5)" — pins the `enabled ? (` shape and forbids the old
`disabled={!model.closeout.enabled}`.

### D1-5 — "VIN R10482" (classifier A, production-visible on three screens)
**Root cause.** Both contracts titled the row `VIN ${last6}` — six characters
of a seventeen-character identifier, drawn as if it were the whole thing, and
promoted over the car itself.

**Changed.** In `stop-workspace-contract.ts` and `stop-closeout-model.ts` the
title is the vehicle (`2024 BMW X5 · Alpine White`, falling back to the neutral
noun) and the identifier is meta: `VIN …R10482`, with
`vinAccessibilityLabel` = `VIN ending R 1 0 4 8 2` — the same form
`load-detail-contract.ts` has used since load detail was rebuilt. The closeout
row keeps year/make in its title and carries the VIN line as its subtitle.

**Proving tests.** contract: four assertions on title/vinLine/accessibility and
the fallback; guard: a CLASS guard that reads every `src/screens/*.ts` contract
plus `stop-closeout-model.ts` (comments stripped) and fails on any
`` `VIN ${…last6}` `` without the ellipsis.

### D1-6 — enabled primary under "0 of 1 confirmed by the office"
**Root cause.** Classifier C: intended behaviour (the confirms are queued on
this device and the server re-checks them) that reads as a bug because nothing
said so.

**Changed.** `CloseoutAction.caption` — `Sends 1 inspection saved on this
iPhone` — set when the action is enabled, the office has confirmed fewer than
the total, and this device holds at least one. Null otherwise. It is gated on
`enabled` as well as the stated condition: a button that cannot be pressed
sends nothing, and saying otherwise is the fabricated-signal shape (C-31).

**Proving tests.** four in `stop-closeout-model.test.ts` (enabled + caption,
plural form, nothing to caption when the office confirmed everything, disabled
→ existing reason and no caption).

### D1-7 — banner titled with the screen's own name
**Root cause.** `<FieldAlert title="This stop" detail={message} />` on both
screens: the headline was the screen's name.

**Changed.** The message IS the title, with no detail — the one-line neutral
form the refusal banner already rendered.

**Proving test.** guard: "never titles a banner with the screen's own name".

Also folded in per D1-1: the `waiting` refusal banner ("Signed on this device,
not sent yet — sync to complete") is no longer drawn, because that headline is
the accountability line boxed a fourth time. A refusal the driver must ACT on
still gets its banner (danger), and "Try again" survives both paths.
`refusalView`'s signature and return shape are untouched (package C owns it).

### D1-8 — the feedback sheet was a satisfaction sticker in an evidence flow
**Root cause.** Green seal glyph in a green tinted tile, green "DELIVERY
SIGNED" overline, the question as a 30pt display H1, two lines justifying the
question, a filled blue `arrow.down.circle.fill` on a non-interactive row,
thumbs-up/exclamation answer tiles tinted success/warning, and a hand-drawn
"Send feedback" pressable painted `surfaceMuted`.

**Changed.** New `src/screens/stop-feedback-copy.ts` owns every sentence (title
"Stop feedback", the question as a field label, the two notes hints, the
answers taken off the wire's own `STOP_FEEDBACK_ANSWERS`, and
`stopFeedbackContextLine`). The sheet is rebuilt on shared primitives: no
`SymbolView` at all, the leg as a `StatusIndicator` dot+word, the place as two
flat lines, `ChoiceChipGroup` (achromatic `selectedChip`, `control` radius,
label only) for Yes/No, `FieldAction` as the one real primary, `ActionRow` as
the quiet Skip.

**Proving tests.** `stop-feedback-copy.test.ts` (copy contract, run for real in
node) and `stop-feedback-sheet.guard.test.ts` (no green, no amber, no glyph, no
tinted tile, one `FieldAction`, no display role, no literal copy in the JSX).

### D1-9 — the 0% progress bar reads as a stray grey lozenge
**Resolved by deletion, not restyling.** The lozenge is
`VehicleProgressStrip`'s single slot at 0, drawn in
`src/design/capacity-components.tsx` — package A's file. Both stop screens stop
rendering the strip (D1-1 gave its sentence to the header meta), so the lozenge
is gone from the two screens the item names. The primitive itself is unchanged
and still used by the design-system gallery; if package A wants the
full-width-track version, that edit lives in their file.

### D1-10 — bottom clearance
`stop-workspace-screen.tsx`'s `styles.content` already carried
`paddingBottom: mobileLayout.bottomClearance` (as does the closeout). No change
needed; verified rather than assumed.

## Files touched
- `apps/mobile/src/screens/stop-workspace-screen.tsx`
- `apps/mobile/src/screens/stop-workspace-contract.ts`
- `apps/mobile/src/screens/stop-workspace-copy.ts` **(new — LOC split)**
- `apps/mobile/src/screens/stop-workspace-copy.test.ts` **(new)**
- `apps/mobile/src/screens/stop-workspace-rows.test.ts` **(new)**
- `apps/mobile/src/screens/stop-workspace-contract.test.ts`
- `apps/mobile/src/screens/stop-workspace-screen.guard.test.ts`
- `apps/mobile/src/screens/stop-vehicle-row.tsx`
- `apps/mobile/src/screens/stop-closeout-screen.tsx`
- `apps/mobile/src/screens/stop-closeout-screen.guard.test.ts`
- `apps/mobile/src/inspection/stop-closeout-model.ts`
- `apps/mobile/src/inspection/stop-closeout-model.test.ts`
- `apps/mobile/src/screens/stop-feedback-sheet.tsx`
- `apps/mobile/src/screens/stop-feedback-copy.ts` **(new)**
- `apps/mobile/src/screens/stop-feedback-copy.test.ts` **(new)**
- `apps/mobile/src/screens/stop-feedback-sheet.guard.test.ts` **(new)**
- `docs/mobile/launch-readiness-2026-09-08/slop-wave/D1-stop-closeout.md` (this)

`stop-vehicle-row.tsx` was not named in the package list but is owned by no
other package: it is the stop screen's row, split out of
`stop-workspace-screen.tsx` at the LOC ceiling, and D1-1/D1-3/D1-5 all land on
it. Flagging it explicitly.

Route files under `src/app/loads/[id]/stop/` were read and left unchanged —
their `Stack.Screen` options only install the fallback back button, and the
native titles ("This stop", "Close out stop") come from `src/app/_layout.tsx`,
which no D1 item asks to change.

## Files NOT touched (belong to other packages)
`src/design/**` (A/D2) — three items partly live there and are called out
above: `StatusIndicator`'s uppercase label (D1-3),
`VehicleProgressStrip`'s 0% track (D1-9), `ScreenIdentityHeader`'s required
`eyebrow` prop (passed `""` rather than made optional).

## Gates
Run from `apps/mobile`, each into its own log with `EXIT=<n>` appended and
grepped (a wrapper's exit is not the result).

| Gate | Exit | Result |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | clean |
| `node scripts/check-loc.mjs` | 0 | 502 files, max 600 |
| `node scripts/sync-brand-tokens.mjs --check` | 0 | clean |
| `npx eslint .` | 1 | **not mine** — one error, `src/screens/operations-screen.tsx:81` (`setState` synchronously in an effect). Package C's file. My source + test files lint clean (`npx eslint` on them: exit 0). |
| `npx vitest run` | 1 | **not mine** — 1 failed of 3104: `src/domain/fixtures.test.ts` "produces 3 activity rows per load" (got 4). Demo fixtures, another package's file. (An earlier full run also showed `load-detail-contract.test.ts` and `session-capture.test.ts` red; both went green again while I worked — siblings mid-edit.) |

Final run: tsc/LOC/brand clean on the whole tree. My own suites, run together:
**156 passed / 9 files** —
`stop-workspace-contract.test.ts` (36), `stop-workspace-rows.test.ts` (11),
`stop-workspace-copy.test.ts` (9), `stop-workspace-screen.guard.test.ts` (22),
`stop-closeout-model.test.ts` (36), `stop-closeout-screen.guard.test.ts` (14),
`stop-feedback-copy.test.ts` (8), `stop-feedback-sheet.guard.test.ts` (8),
`stop-feedback-host-contract.test.ts` (12, untouched, still green).

## Two LOC splits this change forced
`AGENTS.md` says split, never bump, and `scripts/check-loc.mjs` has an empty
allowlist, so both were hard requirements rather than tidiness:
- `stop-workspace-contract.ts` reached 665 → the copy object and its two
  composers moved to `stop-workspace-copy.ts` (139 lines) and are re-exported
  from the contract, so every existing importer still reads one module.
- `stop-workspace-contract.test.ts` reached 691 → the pure-copy assertions
  moved to `stop-workspace-copy.test.ts` and the row/header presentation
  assertions to `stop-workspace-rows.test.ts` (with a minimal local fixture,
  not a copy of the original suite's).

## Uncertainty for Codex
1. **Where the one sync sentence physically sits.** The item said the identity
   header's `meta` line owns it. `ScreenIdentityHeader` takes a single
   `subtitle`, and day + street address already fill it, so the sentence is the
   one muted line immediately BELOW the header rather than concatenated into
   it. Three muted clauses on one line (date · address · accountability) wraps
   to three lines on an iPhone and reads worse. If you want it inside the
   prop, it is a one-line change in both screens.
2. **The photo-coverage line survived on the row.** D1-1 says the vehicle card
   "keeps only its state word". I kept `8 of 8 photos` (dropping "on this
   iPhone") because the count is the fix for a real reported defect — the
   comment in `stop-vehicle-row.tsx` records that a manifest saying nothing
   about coverage is how "my photos are gone" was reported for evidence that
   was on the device. Deleting it is one line if you disagree.
3. **`eyebrow=""`.** `ScreenIdentityHeader.eyebrow` is still required and its slot has
   `minHeight: 15`, so both pushed screens now render 15pt of empty space where
   the eyebrow was. Making the prop optional is package A's file.
4. **Not measured on a device.** These are composition and copy changes proven
   by node tests and source guards; nothing here was rendered. The stop screen,
   the closeout and the feedback sheet all want a Simulator pass (light + dark +
   XXXL) before this wave ships — in particular the closeout, which lost its
   summary card and now leans on two muted lines under the header.
5. **`stop-vehicle-row.tsx`** was edited although the package list did not name
   it (see Files touched).
