# Package E — PTI (pre-trip/post-trip inspection) — status: COMPLETE

Owner: package E-pti. Worktree `/Users/usaid/Developer/BillingClerk-wt/mobile-slop-0908`,
branch `mobile/slop-fixes-0908`. No commits made (coordinator commits by file name).

## E1 — Pass is a solid green fill (49x per inspection) — DONE

Root cause: `resultTone()` in `pti-item-row.tsx` returned `{ background: palette.success,
ink: palette.instrumentInk }` for a selected "Pass" segment — a bare `palette.success`
fill outside `containerFor`, violating foundation.ts's achromatic-selection law
("selection must come FORWARD ... and it must be ACHROMATIC").

What changed: `src/screens/pti-item-row.tsx` — `resultTone()` now returns:
- selected Pass → `{ background: palette.selectedChip, ink: palette.onSelectedChip }`
  (the same achromatic selection role every other selected chip/segment uses)
- selected Fail → `{ background: palette.dangerSoft, ink: palette.dangerInk }` (a real
  exception, the one place colour is earned)
- selected N/A → `{ background: palette.surfaceMuted, ink: palette.ink }` (same quiet
  fill as unselected; only the ink darkens so the tap still visibly registers)

Proving test: new `src/screens/pti-item-row.guard.test.ts` — asserts (a) the file never
references a bare `palette.success`, (b) `resultTone`'s Pass branch returns
`selectedChip`/`onSelectedChip`, (c) the Fail branch returns `dangerSoft`/`dangerInk`, and
(d) a fixture self-test proving the detector actually fires on a reintroduced
`palette.success` selection fill. `signal-tone.guard.test.ts` itself is scoped to the seven
money screens by design (not PTI), so a dedicated PTI guard was added instead — the item's
"or add a PTI guard" option.

How it reads now: the 49 Pass taps across an inspection are ink-on-white (light) /
white-on-ink (dark) — the same colour every other selected control in the app uses. Green
never fills a selection; it only appears as the terminal "Logged" status on the success
screen (E5).

## E2 — action colour spent on pagination, two stacked full-width slabs — DONE

Root cause: `pti-checklist-screen.tsx`'s footer rendered a full-width secondary
`FieldAction` ("Back: {section}") stacked directly above a full-width primary
`FieldAction` ("Next: {section}") — two stacked full-width slabs (banned by
COMPOSITION_SPEC §5), and the label duplicated the section name the chip strip above
already names.

What changed: `src/screens/pti-checklist-screen.tsx` footer is now one row: a compact
text+chevron "Back" (`FieldPressable`, no slab, 44pt `minHeight`, `hitSlop`) at the left
gutter, beside the one primary `FieldAction`, now labelled "Next section" / "Review & sign"
(section name dropped — the chip strip already names it). At accessibility text sizes
(`fontScale >= 1.6`) the row drops to a column so "Back" gets its own line above the
primary without becoming a second slab.

Proving test: gates (tsc/eslint/vitest) plus `composition-rhythm.guard.test.ts`, which
already scans `pti-checklist-screen.tsx` for rhythm/overline/header/nesting violations —
all still pass. No dedicated new guard: this is a JSX-shape/layout fix (one primary,
compact secondary), not a colour-token misuse the existing guard idiom targets.

How it reads now: one blue primary at the bottom of each checklist section; "Back" is a
quiet, compact secondary action that no longer competes with it for weight.

## E3 — 49 white cards / 147 gray pills / four button grammars — DONE (partial: one sub-item is out of file scope)

Root cause: each `PtiItemRow` drew its own white card (`borderRadius: mobileRadius.card,
padding: 14`) holding three separately-rounded, equally-stretched pill buttons, and an
invalid/unanswered row used a 2pt red border ring around that card.

What changed: `src/screens/pti-item-row.tsx` —
- Row is now flat: no card fill/radius/padding of its own; a hairline separator
  (new `isLast` prop, threaded from `pti-checklist-screen.tsx`'s
  `section.items.map((item, index) => ...)`) sits between rows instead.
- The three answers are now ONE segmented control (`mobileRadius.control` shell, hairline
  dividers between segments, `alignSelf: 'flex-end'`), not three separately-rounded
  full-width pills. At accessibility text sizes it drops to a full-width column stack so
  every segment still clears the 44pt touch-target floor.
- The invalid/unanswered state is now `containerFor(palette, 'danger')`'s soft fill (row
  background + matching ink text) instead of a red border ring.

Skipped (file ownership — flagging for package A / the coordinator): the item also asks to
retire the outlined-button treatment on "Choose from Photos" (the defect-detail camera
capture control) in favour of the quiet secondary `FieldAction`. That control lives in
`src/design/inspection/camera-evidence-capture.tsx`, which is under `src/design/**` —
explicitly package A's file per the preamble ("Do NOT edit `src/design/**`"). Not touched.

Proving test: `pti-item-row.guard.test.ts` (shared with E1) plus the full vitest run and
`composition-rhythm.guard.test.ts`'s existing scan of `pti-checklist-screen.tsx` (which
renders these rows).

How it reads now: a flat, hairline-separated checklist with one compact segmented control
per row, right-aligned; the only card-like fill left on a row is the soft danger tint on a
genuinely unanswered item.

## E4 — dead "Section checked" full-width slab — DONE

Root cause: `pti-checklist-screen.tsx` rendered a `FieldAction disabled tone="secondary"`
labelled "Section checked" once a section was complete — a dead, unpressable full-width
control that stayed visible and tap-testable forever.

What changed: `src/screens/pti-checklist-screen.tsx` — once `progress.complete`, the
`FieldAction` is replaced by a quiet muted `Text` line, "Section confirmed clear" (no slab,
no disabled-button affordance, matching §5's "dead controls are deleted, not explained").
While incomplete, the real "Confirm section clear" `FieldAction` is unchanged.

The bulk-confirm instruction copy ("Check each exception, or confirm this whole section is
clear.") was already a single, ~62-character sentence — left unchanged; no multi-sentence
or clamp-worthy copy was found on this screen. (Package A owns the primitive's clamp fix
per the preamble; this item only asked me to confirm the copy itself was already one
sentence, which it is.)

Proving test: gates only — this is a JSX-shape change (dead-control removal), not a
colour-token misuse the existing guard idiom targets.

How it reads now: an incomplete section shows a real, tappable "Confirm section clear"
button; a completed section shows one quiet line and no button at all.

## E5 — PTI success screen: hero slab, icon-in-circle, stopwatch, redundant stat — DONE, with one documented interpretation choice

What changed, `src/screens/pti-success-screen.tsx`:
- (a) Deleted the card H1 ("Inspection logged") that duplicated the Stack title
  (`src/app/pti/[type]/success.tsx` still sets `<Stack.Title>Inspection logged</Stack.Title>`
  — untouched; that specific string wasn't part of this item).
- (b) Replaced the `successSoft` hero slab + solid-fill icon-in-circle with a flat
  composition: `StatusIndicator` (dot + status word — "Logged"/green only in the
  acknowledged case; "Needs attention"/danger, "Sending"/info, "Saved on this
  phone"/warning for the other submission states), an ink `title` line, and one muted meta
  line.
- (c) Deleted "Inspection completed in 14m 11s" and the `quiet`/sub-60s branch entirely —
  duration is no longer shown in any state. Removed the now-unused `durationSeconds` /
  `formatDurationLabel` / `isSubSixtySeconds` imports from `pti-domain` (still exported and
  tested there by `pti-domain.test.ts`; only this screen's usage was removed).
- (d) Deleted the "0 / DEFECTS" stat cell, its `Stat` helper component, and the
  `stats`/`stat`/`statValue`/`statLabel` styles.

**Interpretation note for review**: the item's literal example meta line is "Truck 101 +
Trailer 7 · 11:19 AM · no defects", and separately calls out "ink title" as its own element.
The equipment identity was completely absent from this screen before (every other PTI
screen opens with it), so I read "ink title" as the object-first headline
(`draft.equipmentLabel`, the same role `pti-checklist-screen.tsx` and
`pti-review-screen.tsx` already give it) and built the meta line from the remaining facts
rather than repeating the equipment: `{completedTime} · {defect count text} · {Server
confirmed./Saved.}` (e.g. "11:19 AM · no defects · Server confirmed."). The M-45
demo-vs-server truth clause (`confirmedClause`) is preserved in the meta line — dropping it
would reintroduce the exact false-claim defect class that comment documents (demo settles
`acknowledged` locally with no real server behind it). If the literal string (equipment
folded into the meta line instead of the title) is required, this is a one-line change to
the acknowledged branch of `body` — flagging for Codex to confirm intent.

Proving test: gates; `pti-success-screen.tsx` is in `composition-rhythm.guard.test.ts`'s
scope (`*-screen.tsx`), so its §1/§4/nesting/rhythm checks still pass — no new overline, no
`ScreenIdentityHeader` (there never was one; pushed screen), no `containerFor`-tinted
nested Views (the hero's own `containerFor` call was deleted entirely, along with the
`containerFor` import).

How it reads now: a flat status line ("● Logged"), the truck/trailer identity as the
headline, one muted meta line with the time, defect count and the demo/server truth clause
— then the unchanged "Done" primary + ActionRows below (kept exactly, per the item).

## E6 — Review/sign: duplicate "Signature" heading — DONE

Root cause: `pti-review-screen.tsx` rendered `<SectionHeader title="Signature" />`
immediately above `<SignatureField label="Driver signature" .../>`, which already renders
its own "Driver signature" label — the same fact stated twice, 60pt apart.

What changed: `src/screens/pti-review-screen.tsx` — deleted the `SectionHeader` line;
`SignatureField`'s own label carries it. Removed the now-unused `SectionHeader` import,
`useWindowDimensions` import, and the `fontScale`/`accessibilityLayout` locals that existed
solely to feed that one `SectionHeader` call (nothing else in the file used them).

Proving test: gates (tsc catches the unused-import surface if anything were missed; eslint
+ vitest confirm no regression). No dedicated guard: a one-off duplicate-heading removal,
not a recurring colour/layout class.

How it reads now: one heading for the signature ("Driver signature"), not two.

## E7 — PTI defects card: filled status pill, flat weight, one card in empty canvas — DONE

Root cause: each open defect was one large `FieldPressable` card with a filled severity
pill ("Out of service"/"Needs repair" on a solid tinted background — the last filled status
pill anywhere in the app), the equipment line and the defect-name line drawn at
near-identical weight (`cardTitle` vs `bodyStrong`), and a hand-drawn "tap me" text+chevron
row standing in for a real drill-in affordance.

What changed: `src/screens/pti-defects-screen.tsx` — each defect is now a flat row group,
hairline-separated from its neighbours (no per-defect card fill/radius/padding):
- Defect name is the primary heading (`rowTitle`).
- Equipment + reporter + date collapse into one muted meta line below it (plus the note, if
  present, as a second muted meta line).
- Severity is a `StatusIndicator` dot+word (`danger` for Out of service, `warning` for
  Needs repair) trailing the copy — never a filled pill.
- "Record completed repair" is now the real `ActionRow` primitive (title + chevron),
  replacing the hand-rolled text+`SymbolView` row and the outer `FieldPressable` card (the
  action row itself is now the only pressable per defect).

Proving test: gates only (tsc caught one integration bug during this change: `ActionRow`
has no `accessibilityHint` prop — fixed by folding the hint into `accessibilityLabel`
instead, since `ActionRow`, a package-A-owned primitive, wasn't mine to extend).

How it reads now: a plain list of defects — name first, equipment/reporter/date as meta, a
colour-coded dot+word for severity, and a real chevron row to record the repair. The
true-empty ("No open PTI defects") state was not touched — it wasn't named in this item and
already reads as a genuine empty-state banner, not a list row.

## Gates (from `apps/mobile`, worktree `mobile-slop-0908`)

| Gate | Command | Result |
| --- | --- | --- |
| tsc | `npx tsc --noEmit` | EXIT=2 overall, but **zero errors in any `pti-*` file**. All 19 remaining errors are in sibling files I never touched: `src/inspection/inspection-review-contract.test.ts`, `src/screens/operations-today-contract.test.ts`, `src/screens/operations-today-screen.tsx`, `src/screens/stop-workspace-contract.test.ts`, `src/screens/driver-earnings-screen.tsx` — half-edited by other packages sharing this checkout, per the preamble. |
| eslint | `npx eslint src/screens/pti-item-row.tsx src/screens/pti-checklist-screen.tsx src/screens/pti-success-screen.tsx src/screens/pti-review-screen.tsx src/screens/pti-defects-screen.tsx src/screens/pti-item-row.guard.test.ts` | EXIT=0, clean |
| vitest (targeted) | `npx vitest run src/screens/pti-item-row.guard.test.ts src/screens/composition-rhythm.guard.test.ts src/components/signal-tone.guard.test.ts src/pti/pti-domain.test.ts src/design/typography-guard.test.ts src/design/radius-guard.test.ts` | EXIT=0, 795/795 passed |
| vitest (full run) | `npx vitest run` | EXIT=1 — **all 19 failures are in files outside this package**: `src/inspection/session-capture.test.ts`, `src/navigation/role-navigation.test.ts`, `src/screens/inspection-step-content.guard.test.ts`, `src/screens/operations-today-contract.test.ts`, `src/screens/settlement-detail-contract.test.ts`. No PTI test file failed (2999/3018 passed overall). |
| check-loc | `node scripts/check-loc.mjs` | EXIT=1 — the one offender is `src/screens/stop-workspace-contract.test.ts` (691 lines), not a file this package touched. Every `pti-*` file touched here is well under 600 LOC (largest is `pti-checklist-screen.tsx` at 404). |
| sync-brand-tokens | `node scripts/sync-brand-tokens.mjs --check` | EXIT=0 |

No gate failure traces to a file this package owns or touched. The tsc/vitest/check-loc
failures above are sibling packages' in-progress edits sharing this worktree, per the
preamble's "A red gate caused by a sibling's half-edit is not yours to fix" — flagging for
the coordinator's final full-tree gate run, not re-attempted here.

## Items skipped and why
- E3's "Choose from Photos" outlined-button retirement: lives in
  `src/design/inspection/camera-evidence-capture.tsx` (package A's file, `src/design/**`).
  Not touched.

## Files touched
- `apps/mobile/src/screens/pti-item-row.tsx`
- `apps/mobile/src/screens/pti-checklist-screen.tsx`
- `apps/mobile/src/screens/pti-success-screen.tsx`
- `apps/mobile/src/screens/pti-review-screen.tsx`
- `apps/mobile/src/screens/pti-defects-screen.tsx`
- `apps/mobile/src/screens/pti-item-row.guard.test.ts` (new)
- `docs/mobile/launch-readiness-2026-09-08/slop-wave/E-pti.md` (this report)

`src/app/pti/**` (Stack options) and `src/screens/pti-today-card.tsx` were read but not
edited — no item required a Stack-options or Today-card copy change.
