# The Dynamic Type dead band — screen-by-screen sweep, 2026-09-08

Branch `mobile/xxxl-sweep-0908` (from `origin/main` `e15d8a49`). Measured on the
booted iPhone 17 Simulator `89E08602-CADA-4260-B454-580AA9B48048` (402 x 874 pt),
demo Metro from `/Users/usaid/Developer/BillingClerk-wt/mobile-slop-0908`.
Frames are Simulator points from `idb ui describe-all`; a frame FAILS when
`x + width > 402`, `x < 0`, two sibling frames overlap, or a primary control is
not fully on screen. Screenshots in the session scratchpad
`.../scratchpad/xxxl-sweep/`.

## The band being closed (from R3-0/R3-2)

iOS Settings text sizes measure `fontScale` L 1.0, XL ~1.12, XXL ~1.24,
XXXL ~1.35. The app's stacking thresholds are `fontScale >= 1.4`
(`InstrumentLabel`, two stop screens) and `fontScale >= 1.6`
(`accessibilityLayout`, ~20 screens). Everything a non-accessibility user can
pick therefore renders the DEFAULT layout, one third larger.

## Method note (measuring correctly)

- `idb ui swipe` needs `--duration 0.6 --delta 8` to scroll a React Native
  ScrollView. A default (instantaneous) swipe registers as nothing and looks
  exactly like "the list will not scroll any further" — it produced one false
  finding this session (More at XXXL appeared to have unreachable role buttons;
  a slow swipe reached them, so there is no bug).
- `idb ui describe-all` collapses an `accessible` row into ONE frame, so
  overflow INSIDE a row is invisible to the frame dump; those are judged from
  the screenshot.
- Relaunch (terminate + launch, wait for the tab bar + settle) after every
  `xcrun simctl ui booted content_size`, or the layout measured is the old one.

## Per-screen measurement — `extra-extra-extra-large`

| # | role | screen | verdict | evidence |
| --- | --- | --- | --- | --- |
| 00 | owner | Today | fits | `00-owner-today-xxxl.png`; widest frame r=384 |
| 01 | owner | More / Account | fits | `01-more-owner-xxxl.png`, `02-more-bottom-xxxl.png` |
| 10 | driver | Today | fits | `10-driver-today-xxxl.png`; identity badge x=299 w=85 r=384 |
| 11 | driver | Work list | fits | `11-driver-work-xxxl.png`; filter chips r=362.7 |
| 12 | driver | Load detail (top) | fits | `12-driver-loaddetail-xxxl.png` |
| 13 | driver | Load detail (stops/activity) | fits | `13-driver-loaddetail-stops-xxxl.png` |
| 14 | driver | Stop workspace | fits | `14-driver-stop-xxxl.png` |
| 15 | driver | Inspection — photos | fits | `15-driver-inspection-xxxl.png`; footer `Close` x=14 w=82.3 + `Continue to review` r=388 |
| 16 | driver | Condition sheet | fits (stacked) | `16-driver-condition-xxxl.png`; footer 3 rows x=16 w=370 — the R3-2 fix holding |
| 20 | driver | PTI — checklist (section 1) | fits, cramped | `20-driver-pti-start-xxxl.png`; item label squeezed to w=161.3 (3 lines), segmented Pass/Fail/N/A r=383.7 |
| 21 | driver | PTI — fail detail (note/severity/photo) | fits | `21-driver-pti-fail-xxxl.png`; severity chips Minor/Needs repair/Out of service r=373.7 (10pt spare) |
| 22 | driver | PTI — section footer | fits | `Back to <section>` x=18 w=66.3 + `Next section` x=96.3 w=287.7 r=384 |
| 30 | driver | Pay | fits | `30-driver-pay-xxxl.png`; every money value right-aligned to r=384 |
| 31 | driver | Statement | fits | `31-driver-statement-xxxl.png` |
| 32 | driver | Inbox | fits | `32-driver-inbox-xxxl.png`; preview ellipsizes, no vertical clipping |
| 33 | driver | Conversation | fits | `33-driver-conversation-xxxl.png`; composer TextArea r=337 + Send x=346 r=390 |
| 40 | owner | Dispatch / work list | fits | `40-owner-dispatch-xxxl.png`; filter chips r=362.7 |
| 41 | owner | Money | fits (empty state) | `41-owner-money-xxxl.png` |
| 42 | owner | Team | fits (empty state) | `42-owner-team-xxxl.png` |
| 43 | owner | Expenses | fits (demo stub) | `43-owner-expenses-xxxl.png` |
| 50 | dispatcher | Dispatch (Today) | fits | `50-dispatcher-today-xxxl.png` |
| 51 | dispatcher | Drivers | fits (empty state) | `51-dispatcher-drivers-xxxl.png` |
| 60 | accountant | More / Account | fits | `60-accountant-home-xxxl.png` |
| 61 | accountant | Today | fits | `61-accountant-today-xxxl.png` |
| 62 | accountant | Billing | fits (empty state) | `62-accountant-billing-xxxl.png` |

The PTI section chip strip reports frames far past 402 (`Tires & Wheels` r=548,
… `Emergency Kit` r=1548). That is a HORIZONTAL ScrollView, not an overflow —
the off-screen chips scroll into view — so it is excluded from the flag rule.

**Result of the XXXL pass: no screen reachable in demo mode overflows the
402pt viewport, and no primary control is off screen.** The dead band's one
measured hard failure — the condition footer's `Done` at x=399 — was already
closed by R3-2's `LARGE_TEXT_STACK_SCALE`, and that fix holds here (row 16).

## Screens not reached (and why)

| screen | why |
| --- | --- |
| PTI review / success | needs all 49 checks answered; `Confirm section clear` only took on section 1 in demo, and answering 49 items by tap was outside the turn budget |
| Stop closeout, feedback | gated behind completing every vehicle inspection on the stop (8 photos each) |
| Guided inspection camera | FROZEN release source — measured only, never edited; the Simulator has no camera so the screen falls back to the photo-library path already covered by row 15 |

## Root-cause fixes

Committed as `19a9d9f4` on `mobile/xxxl-sweep-0908`.

### 1. The dead band's real defect is the UNNAMED threshold, not a broken screen

The sweep above says no screen overflows at XXXL today, so nothing was
restacked to make it fit — the standing instruction is to fix what does not
fit, not to restyle what does. What the sweep DID find is the mechanism that
produced R3-2 and would produce the next one: three different hand-picked
numbers deciding the same two questions.

Measured, on this Simulator, by reading the rendered HEIGHT of uncapped text
(`maxFontSizeMultiplier` 1.8, the "Tuesday, September 8" subtitle) at each
Settings size:

| content size | subtitle height | implied `fontScale` |
| --- | --- | --- |
| `large` (default) | 15.7 | 1.00 |
| `extra-large` | 17.7 | ~1.13 |
| `extra-extra-extra-large` | 21.0 | ~1.34 |
| `accessibility-medium` (AX1) | 28.0 | ~1.78 |

Nothing lands between ~1.34 and ~1.78. So `fontScale >= 1.4` (two stop
screens, `InstrumentLabel`) and `fontScale >= 1.6` (twenty screens) were the
SAME predicate on iOS — while reading like two different intentions, and
while `1.4` reads like "at large text" and fires for nobody who has not turned
on the accessibility sizes. That misreading is exactly what shipped `Done`
82pt off the right edge at XXXL.

Fix: `ACCESSIBILITY_LAYOUT_SCALE = 1.6` in `src/design/foundation.ts`,
carrying the table above, exported from `src/design/index.ts`, read by all 24
call sites (`src/design/mobile-components.tsx`, `src/components/vehicle-manifest.tsx`
and twenty screens). Behaviour is unchanged at every size a user can select —
that is the point: it is a rename that makes the next threshold impossible to
invent silently.

Guard: `src/design/font-scale-threshold.guard.test.ts` (new, 3 cases) —
every `fontScale` comparison in `git ls-files src` names a constant, never a
number; both shared constants are actually used; `DETAIL_LINE_GROWTH_SCALE`
(`action-row.tsx`) is pinned as the ONE permitted local threshold, so a
second private one fails the build; and the two constants must sit on the
measured sides of the band (`LARGE_TEXT_STACK_SCALE` in (1, 1.11],
`ACCESSIBILITY_LAYOUT_SCALE` in (1.35, 1.78)). Comments are stripped first.
**Falsified:** restoring `fontScale >= 1.6` in `inbox-screen.tsx` turns 2 of
the 3 cases RED, naming the file.

### 2. The recorded `Done`-pill drift: the footer never fitted its own gutter

MEASURED at the DEFAULT text size, before the fix:

| element | frame | right edge |
| --- | --- | --- |
| `0 condition marks` | x=16 w=122.7 | 138.7 |
| `No damage found` | x=150.7 w=161.7 | 312.3 |
| `Done` | x=324.3 w=73.3 | **397.7** |

The bar's content box is 402 − 16 − 16 = 370pt. With `gap: 12` the three
children demand 122.7 + 12 + 161.7 + 12 + 73.3 = 381.7pt, so the row
overflowed its own padding by 11.7pt and `Done` painted 4.3pt from the screen
edge instead of 16.

It is NOT a wave regression, and there was nothing to "restore": `git show`
on both `5d9819ae` (pre-wave) and `origin/main` gives byte-identical
`FieldAction` `action`/`actionText` styles and identical
`mobileTypography.body`/`label`/`rowTitle`. The row has always been 11.7pt
too wide for its gutter; the earlier 385.7 reading came from a different
screen state, not from different code.

Fix (`src/screens/condition-diagram-screen.tsx`): drop the fixed row `gap`
and let `justifyContent: 'space-between'` separate the children out of the
12.3pt of SLACK, which is the whole point of that property; the stacked
variant keeps `gap: 12`, where the axis is vertical and there is no slack to
distribute. `flexWrap` and `flexShrink` stay banned for the reasons R3-2
measured.

Guard: a new case in `src/screens/condition-diagram-screen.guard.test.ts`
("keeps the one-line footer inside its own 16pt gutter") pins
`space-between`, the ABSENCE of a row gap, and the presence of the stacked
`gap: 12`. **Falsified:** re-adding `gap: 12` to `actionBar` turns it RED.

## Per-screen fixes

None. Nothing else measured as not fitting, and the sweep's rule was to make
things fit, never to restyle what already does.

## Before / after (re-shot after the fix, Metro restarted with `--clear`)

| size | before | after |
| --- | --- | --- |
| `large` | `70-condition-large-before.png` — `Done` x=324.3 w=73.3 → **397.7** | `90-condition-large-after.png` — `Done` x=312.7 w=73.3 → **386.0**, one line, nothing truncated |
| `extra-large` | (stacked already, R3-2) | `91-condition-xl-after.png` — stacked, three rows x=16 w=370 → 386 |
| `extra-extra-extra-large` | `16-driver-condition-xxxl.png` — stacked, 3 × (x=16 w=370) | `92-condition-xxxl-after.png` — identical, 3 × (x=16 w=370) → 386 |

The other 24 screens were not re-shot: the constant rename cannot change
their layout at any selectable size (same numeric threshold, proved above and
by the guard's band assertions), and the full mobile suite covers the
substitution.

## Gates (from `apps/mobile`, `EXIT=` read from each log)

| gate | result |
| --- | --- |
| `npx tsc --noEmit` | EXIT=0 |
| `npx eslint .` | EXIT=0 |
| `npx vitest run` | EXIT=0 — 178 files, 3140 tests |
| `node scripts/check-loc.mjs` | EXIT=0 (512 files, max 600; the first draft of the footer comment pushed `condition-diagram-screen.tsx` to 601 and was trimmed rather than allowlisted — the ratchet only tightens) |
| `node scripts/sync-brand-tokens.mjs --check` | EXIT=0 |
| `npm run -s verify:ios:pins` | EXIT=0 — tests 46 / pass 46 |

## Left open

- **PTI review + success screens were never reached.** They need all 49
  checks answered; in demo `Confirm section clear` took on section 1 and not
  on the sections after it (worth its own look — it may be a real defect, but
  it was not reproduced carefully enough to file). Their source carries the
  same `accessibilityLayout` predicate, now the shared constant.
- **Stop closeout and the feedback step** sit behind completing every vehicle
  inspection (8 photos each) — not reached in the budget.
- **`guided-inspection-camera-screen.tsx` is FROZEN** (release-digest source):
  measured only. The Simulator has no camera, so the reachable path is the
  photo-library fallback already measured in row 15.
- **A judgment call:** the PTI checklist at XXXL squeezes each item label to
  161.3pt against a 192pt segmented control, so "No fluid puddles under rig"
  wraps to three lines. It FITS (nothing clipped, nothing off screen), so it
  was left alone — but if the owner wants that row to stack one size earlier,
  the knob now has a name and one place to change.
- **Two Simulator-driving traps worth keeping** (they each cost a false
  finding this session): a default-duration `idb ui swipe` does not scroll a
  React Native ScrollView at all — use `--duration 0.6 --delta 8`, and settle
  before reading frames, or the tap lands on stale coordinates; and the demo
  build resets its ROLE to Owner on every relaunch, so the role must be
  re-selected after each `content_size` change.
