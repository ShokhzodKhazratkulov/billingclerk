# Launch-readiness follow-ups — build report (2026-09-08)

Branch `mobile/launch-followups-0908`, worktree
`/Users/usaid/Developer/BillingClerk-wt/mobile-followups`, base `977c2e81` (tip of
`mobile/launch-readiness-0908`). One commit per work package, staged by file name.

## WP-1 — Inspection screen: one overline, not two

`inspection-screen.tsx` drew its own eyebrow ("Pickup evidence" / "Delivery
evidence", `mobileTypography.overline`) AND `inspection-step-content.tsx` drew a
per-step `sectionLabel` also styled `mobileTypography.overline` ("REQUIRED
PHOTOS" / "EVIDENCE REVIEW" / "LEGAL HANDOFF", plus a conditional "CONDITION
MARKS" on the review step) — two uppercase overlines rendering together on
every step. COMPOSITION_SPEC §4 allows one per screen and names inspection by
name ("Kill overline soup on load detail, inspection, More, stop workspace").

Fix: `inspection-screen.styles.ts`'s `sectionLabel` now spreads
`mobileTypography.sectionTitle` (sentence case) instead of `overline` — the
same role `condition-diagram-screen.tsx` and `stop-closeout-screen.tsx` already
use for their own in-body section headers — and the four render sites in
`inspection-step-content.tsx` were re-typed to sentence case ("Required
photos", "Evidence review", "Condition marks", "Legal handoff"), colour moved
from `palette.faint` to `palette.ink` to match that role's existing usage
elsewhere. `inspection-step-content.guard.test.ts`'s literal-ordering check
(previously keyed on the string `'EVIDENCE REVIEW'`) was updated to key on
`'Evidence review'`; the ordering guarantee it pins is unchanged.

Files: `apps/mobile/src/screens/inspection-screen.styles.ts`,
`apps/mobile/src/screens/inspection-step-content.tsx`,
`apps/mobile/src/screens/inspection-step-content.guard.test.ts`.
Commit `04bccc06`.

## WP-2 — Pay screen: one meta line, not two

`driver-earnings-screen.tsx` (the driver's "Pay" tab) rendered
`statement.meta.workPeriodLabel` twice: once as `ScreenIdentityHeader`'s
`subtitle` (the header's one muted meta line, COMPOSITION_SPEC §1) and again
in `StatementLead`'s `heroMetaRow`, directly under the hero payout value.
Removed the duplicate `Text` and its now-dead `heroPeriod` style; the hero
meta row keeps only the `StatusIndicator` (dot + status word), which is the
one thing that row was adding beyond the header.

Files: `apps/mobile/src/screens/driver-earnings-screen.tsx`.
Commit `c216da06`.

## WP-3 — `maxFontSizeMultiplier` sweep (finding S8)

Re-measured the 18 screens `audit-design.md`'s S8 flagged as having
pre-existing `<Text>` with zero dynamic-type cap. Most had already been fixed
by other builders since that audit; 7 still had gaps, 43 `<Text>` sites total:
`office-money-screen.tsx` (7), `load-finance-screen.tsx` (2),
`pti-checklist-screen.tsx` (7), `trip-today-instrument.tsx` (8),
`pti-defects-screen.tsx` (8), `pti-item-row.tsx` (6), `pti-success-screen.tsx`
(5). `load-card.tsx` no longer exists (already deleted per the rebuild).
`trip-overview-screen.tsx`'s one flagged site is a deliberate
`allowFontScaling={false}` on a fixed 32×32 sequence-number badge, already
commented as intentional — left untouched.

Mechanical only, no restyling: every `<Text>` got the multiplier already used
elsewhere in the *same file* for its typography role — `meta`/`label` → 1.8,
`overline` → 1.7, `title`/`titleLarge` → 1.6, `micro`/`microNumeric` → 2.0,
`bodyStrong` → 1.8 — matching the house convention measured across
`src/design` and `src/screens` before making any edit. Nested inline colour
spans inside an already-capped parent `Text` (e.g. the "· overdue" clause in
`office-money-screen.tsx`) got their own matching cap, since React Native's
`maxFontSizeMultiplier` does not cascade from a parent `Text` to a nested one.

Files: `apps/mobile/src/screens/{office-money-screen,load-finance-screen,
pti-checklist-screen,trip-today-instrument,pti-defects-screen,pti-item-row,
pti-success-screen}.tsx`. Commit `4c9620c3`.

## WP-4 — Rhythm + composition guard (COMPOSITION_SPEC §8)

New `apps/mobile/src/screens/composition-rhythm.guard.test.ts`, in the
`LEGACY_EXEMPT` idiom of `typography-guard.test.ts` /
`signal-tone.guard.test.ts` (default-enforced for every file in scope, a
narrow measured carve-out for a pre-existing violation, never a place to hide
a new one). Scope is `src/screens/*-screen.tsx` — the actually-routed
screens — joined with a sibling `*.styles.ts` file when one exists
(`inspection-screen.tsx`, `guided-inspection-camera-screen.tsx`), so a style
key defined on the far side of that split is still visible to the scan.

Four detectors, each with its own deliberately-broken-fixture test proving it
fires before it's run against the real tree (comments are stripped from all
scanned source first, so a guard can't be satisfied or defeated by editing
prose):

1. **§8 rhythm** — no numeric `paddingHorizontal`/`paddingBottom` literal on a
   style object keyed exactly `content` or `container` (must route through
   `mobileLayout.screenGutter` / `mobileLayout.bottomClearance`).
2. **§4 overline** — at most one Text styled with `mobileTypography.overline`
   (or its `instrumentLabel`/`microLabel`/`tinyLabel` aliases) per screen.
3. **§1 header** — at most one `<ScreenIdentityHeader>` per screen.
4. **Card-in-card** — no `containerFor`-tinted `View` nested inside another
   one, detected structurally via `View`-tag depth tracking (open/close/
   self-close), not text proximity — so two sibling tinted Views in the same
   file don't false-positive.

At the time this guard first landed, three narrow, measured exemptions
disclosed pre-existing violations outside WP-1/2/3 scope
(`pti-success-screen.tsx`'s rhythm literals, `office-money-screen.tsx`'s two
overlines, `pti-checklist-screen.tsx`'s two `ScreenIdentityHeader` sites).
WP-6 and WP-7 (below) fixed the first two and removed their exemptions, so
the guard now enforces both directly; only the third remains, and it is a
genuine false positive rather than a live defect — see WP-6/WP-7.

The card-in-card check needed no exemption from the start — the real tree
was already clean.

Files: `apps/mobile/src/screens/composition-rhythm.guard.test.ts`.
Commit `cd322e79` (the two now-removed exemptions were deleted in WP-6's and
WP-7's own commits below, not by amending this one).

## WP-5 — Trip demo fixtures: SKIPPED, needs `app-provider.tsx`

Both trip screens (`src/app/trips/[id].tsx` → `TripOverviewScreen`, and
`src/app/trips/[id]/stops/[stopId].tsx` → `trip-stop-screen.tsx`) read trip
data exclusively through `useApp().getTrip(tripId)`. `getTrip` is defined in
`app-provider.tsx` as `trips.find((trip) => trip.id === id)`, and `trips`
itself is:

```ts
const trips = useMemo<MobileTripWorkTrip[]>(
  () => (demoEnabled ? [] : (tripWorkQuery.data?.data.trips ?? [])),
  [tripWorkQuery.data]
);
```

— hardcoded to an empty array whenever `demoEnabled`, with no sibling
`demoTripOverrides`/`visibleDemoTrips`-style fixture plumbing (the pattern
`loads` already has via `visibleDemoLoads(demoRole)` in `domain/fixtures.ts`).
There is no way to make `getTrip` return a fixture in demo mode without
editing this `useMemo` in `app-provider.tsx` — it is the ONLY place `trips`
is assembled, and `app-provider.tsx` is on the frozen release-source list.

Per the task's explicit instruction, this WP is skipped rather than touching
a frozen file. A fixture-only implementation (a `domain/fixtures.ts` demo
trip object + a `demo-overrides` hook, following the exact shape the inbox/
COD/PTI fixtures took in commit `3bedf7da`) is otherwise straightforward and
ready to land the moment `app-provider.tsx`'s `trips` line is back in scope
for an agent, or once an owner/Codex makes that one-line edit directly.

No files changed for this WP.

## WP-6 — office-money-screen.tsx: one overline, not two

Follow-up to WP-4's disclosed exemption: the hero's overline ("OPEN
RECEIVABLES") stays; the secondary stat's overline ("COLLECTED THIS MONTH"),
which rendered unconditionally alongside it (not a mutually-exclusive
branch — a genuine simultaneous second overline), is now `sectionTitle`
(sentence case, "Collected this month"), colour `colors.ink` — the exact
role/colour `inspection-step-content.tsx` uses after WP-1, applied here for
consistency across the app rather than inventing a second convention.

`composition-rhythm.guard.test.ts`'s `OVERLINE_LEGACY_EXEMPT` no longer
carries `office-money-screen.tsx`; the guard now enforces this screen
directly (verified: the overline-count test for this file went from
exempted to passing at 1).

Files: `apps/mobile/src/screens/office-money-screen.tsx`,
`apps/mobile/src/screens/composition-rhythm.guard.test.ts`.
Commit `2e0e5f00`.

## WP-7 — pti-success-screen.tsx: rhythm off literal padding

The `content` style's `paddingHorizontal: 18` / `paddingBottom: 140` were
bare literals rather than the shared rhythm tokens (COMPOSITION_SPEC §8).
Read `driver-earnings-screen.tsx`'s migrated `content` style as the
reference form and applied the same two substitutions:
`paddingHorizontal: mobileLayout.screenGutter`,
`paddingBottom: mobileLayout.bottomClearance`. `mobileLayout` added to the
file's existing `@/design` import. `paddingTop: 40` (a deliberately larger
top offset for this hero-style success screen) and `gap: 24` were left
untouched — WP-7 and the guard only name `paddingHorizontal`/
`paddingBottom`.

`composition-rhythm.guard.test.ts`'s `RHYTHM_LEGACY_EXEMPT` no longer
carries `pti-success-screen.tsx`; the guard now enforces it directly.

`pti-checklist-screen.tsx`'s `HEADER_LEGACY_EXEMPT` entry is untouched, per
instruction — it is a real false positive (two `<ScreenIdentityHeader>`
sites in mutually exclusive early-`return` branches that never co-render),
not a live defect to fix.

Files: `apps/mobile/src/screens/pti-success-screen.tsx`,
`apps/mobile/src/screens/composition-rhythm.guard.test.ts`.
Commit `f8658782`.

## Gates (from `apps/mobile`, run after WP-5 and again after WP-6/WP-7, full tree both times)

| Gate | Command | EXIT | Notes |
| --- | --- | --- | --- |
| TypeScript | `npx tsc --noEmit` | 0 | clean |
| ESLint | `npx eslint .` | 0 | 0 errors, 0 warnings |
| Vitest | `npx vitest run` | 0 | 159 files / 2844 tests passed (+2 over the WP-1..5 run: the guard now enforces 2 more screen/rule pairs instead of exempting them) |
| LOC ceiling | `node scripts/check-loc.mjs` | 0 | 482 files, max 600, all pass |
| Brand tokens | `node scripts/sync-brand-tokens.mjs --check` | 0 | matches web tokens |
| iOS bundle | `FORCE_BUNDLING=1 npm run -s bundle:ios` | 0 | 2542-2543 modules (module count varies ±1 run to run), bundle written |

Each gate was also run scoped to just-touched files after WP-6/WP-7 (tsc,
eslint, the guard test file directly — 119 tests, all passing) before the
final full-tree run above. No gate command was refused by the permission
classifier at any point across all seven WPs.

## Defect-log note

WP-4 originally disclosed `office-money-screen.tsx`'s two-simultaneous-
overline composition defect as new information outside that slice's WPs,
rather than filing it in `docs/DEFECT_LOG.md` unprompted. WP-6 (this same
report) fixed it directly on coordinator instruction, so no DEFECT_LOG entry
is needed now — noting the resolution here for continuity with WP-4's
original note.
