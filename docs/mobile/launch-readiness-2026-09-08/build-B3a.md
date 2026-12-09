# Haulspan mobile composition rebuild — build-B3a (Today + Dispatch/Work)

Branch: mobile/launch-readiness-0908 @ cb565ffc (started). No commits made. No
git checkout/reset/stash run.

Four sibling builders edited the tree concurrently (confirmed via `git status`
on files outside my ownership mid-session: `stop-closeout-screen.tsx`,
`inspection-screen.tsx`, plus a co-edit on `src/design/typography-guard.test.ts`
that landed in parallel with mine — its net effect already matched two entries
I meant to remove, so I left its current on-disk state alone rather than
re-diffing against it).

---

## FILES CHANGED

Owned screens/domain:
- `src/screens/operations-queue-header.tsx` — header rebuilt onto
  `ScreenIdentityHeader`; brand bar/telemetry pill/At-risk tile deleted;
  filter chips moved to `control` radius with no in-chip counts; title now
  route-aware (see design decisions).
- `src/screens/operations-queue-contract.ts` (NEW) — pure `queueMetaLine`,
  split out of the header component because importing the component file
  (which pulls in `react-native`'s `TextInput`/`ScrollView`) breaks vitest's
  rollup parser on RN's own Flow syntax (confirmed empirically, matching the
  `platform-copy.ts` trap noted in `build-sonnet-B1.md`).
- `src/screens/operations-queue-contract.test.ts` (NEW).
- `src/screens/operations-screen.tsx` — threads the new header props
  (`title`, `organizationName`, `accessibilityLayout`); replaces the
  Platform/StatusBar top-padding hack with `useSafeAreaInsets()` + an
  absolute status-bar mask (M-02); rhythm tokens on `listContent`; real
  hairline `ItemSeparatorComponent`.
- `src/screens/operations-today-screen.tsx` — role pill removed from header;
  instrument overline now reads the load number (or "Next"); caption line no
  longer rendered (kept in the accessibility label only); four-cell stat
  strip deleted; "Loads to watch" → "Loads", 4 rows (at-risk first) +
  `ActionRow` "All loads"; accountant gets a two-row "Money" ledger.
- `src/screens/operations-today-contract.ts` / `.test.ts` — `statStripItems`/
  `StatStripItem`/`tickToneFor` deleted (nothing renders them anymore);
  `watchRows` now sorts at-risk first (stable); new `accountantLedgerRows`.
- `src/screens/today-screen.tsx` (driver Today) — route-queue card wrap
  removed (flat rows on canvas); COD chip (`actionSoft` fill + `warning`
  text — an S3 violation) replaced with a plain amber word; three-cell fact
  strip replaced with two ledger rows (Active pay / COD due); dead
  `activeLoadsFact`/`activeLoadsValue` removed.
- `src/screens/today-next-stop-contract.ts` / `.test.ts` — **M-34 fix**: raw
  refusal codes (`inspection_missing`, `insufficient_evidence`, …) no longer
  reach the driver; `refusalHeadline()` maps through `refusalCopy()`, falls
  back to the server's own prose (`reasonError`), and only then falls back to
  the generic "Needs attention" — never a snake_case token.
- `src/screens/pti-today-card.tsx` — rebuilt on `ActionRow`
  (`exceptionWord="Due now"` only when due); tinted `actionSoft` slab, "DUE
  NOW"/"NEXT UP" overlines and the unlabeled streak pill deleted (M-37); the
  "no equipment" state now uses `FieldAlert` instead of a bespoke
  actionSoft+warning card (another S3 instance, fixed as part of the same
  rewrite); "Inspections complete" now routes to PTI history instead of
  being a dead, non-interactive card.
- `src/domain/today.ts` / `.test.ts` — `TodayAction.loadNumber` added (the
  instrument overline's data source); `accountant.cod`'s `shortLabel`
  corrected from `'COD'` to `'COD due'` to match the driver ledger's wording.

Shared design files (I am the only builder touching these; every change is
additive — no export renamed or removed):
- `src/design/mobile-components.tsx` — `ScreenIdentityHeader.badgeLabel`
  widened from required to optional (renders no badge at all when omitted —
  needed for "no role pill on Today"); title `maxFontSizeMultiplier` fixed
  1.65→1.4 (M-47: display role's law); `subtitle` `maxFontSizeMultiplier`
  2→1.8 (meta role's law); `identitySubtitle` literal (13/600) resolved to
  the `label` role instead of an ad-hoc object.
- `src/design/action-row.tsx` — new optional `exceptionWord?: string | null`
  prop (amber suffix on the detail line); default `accessibilityLabel` now
  folds it in.
- `src/design/operational-components.tsx` — `LoadVehicleRow` rebuilt as a
  flat 64pt row (title/meta/trailing money + one exception word); the old
  badge-soup render (customer pill, status pill, amber PICKUP/green DELIVERY
  labels on every ordinary load, car-in-circle, driver chip, COD chip) is
  gone. `StopTimeline`/`TimelineStop`/`StopAction` (the detail-screen route
  rail) are untouched, per the owner's adjudication.
- `src/design/load-row-contract.ts` / `.test.ts` (NEW) — pure row-shaping:
  `loadRowModel`, `loadExceptionWord`, `loadDateRange`.
- `src/design/typography-guard.test.ts` — removed `pti-today-card.tsx` from
  `LEGACY_EXEMPT` and `today-screen.tsx#factLabel` from `SINGLETON_ALLOWLIST`
  (both files are now literal-free). A sibling builder's concurrent edits to
  the same file landed with the same two removals already applied plus their
  own (money-screen) migrations; I left the merged on-disk state as-is.

Not touched (left alone deliberately): `src/app/(tabs)/today/_layout.tsx`,
`operations/_layout.tsx`, `loads/_layout.tsx` — all three already had
`headerShown={false}`, nothing to change. `trip-today-instrument.tsx` — see
SKIPPED.

---

## DESIGN DECISIONS

**A — Header contract (spec §1).** `headerShown={false}` was already in
place on all three tab layouts. `QueueHeader` (Dispatch/Work) now renders
`ScreenIdentityHeader` instead of its own hand-rolled title row — eyebrow =
org name, title = the role's tab word, meta = `queueMetaLine()`. Fixed a
real title bug in the same pass: `OperationsScreen` is mounted at BOTH
`/(tabs)/operations` and `/(tabs)/loads` and used to always read
`ROLE_TAB_LABELS[role].operations`, so a driver's Work tab showed "My loads"
under a tab labeled "Work" (confirmed live in `22-driver-work.png`). It now
reads `usePathname()` and picks `.loads` vs `.operations` accordingly. No
badge on Today for any office role (owner/admin/dispatcher/accountant/
readonly) — the role is not a status; driver Today keeps its availability
badge (a real status).

**B — Dispatch/Work list (spec §2).** `LoadVehicleRow`: title
`"{number} · {origin} → {destination}"`; meta
`"{status} · {vehicle} · [{driver} ·] [{dateRange} ·] [{nextAction}]"`;
trailing tabular money with the one exception word in amber above it, only
when real. The exception word is the load's own `delayReason` text
VERBATIM when present (never recategorized into an invented word like
"Late"/"Auction hold" — the office wrote that sentence, and inventing a
taxonomy for it is exactly the fabricated-signal pattern this codebase's own
C-31 comments warn against), falling back to `"COD due"` only for an
unresolved COD load with no delay reason. Filter chips: `control` radius, no
in-chip counts (the total moved to the header meta). M-02: the FlashList no
longer relies on `contentInsetAdjustmentBehavior="automatic"` (which has
nothing to key off with `headerShown={false}`) — content now gets
`insets.top + screenGutter` of top padding, plus an absolute canvas-coloured
mask exactly `insets.top` tall so a row scrolling toward the top is covered,
not smeared under the clock. M-47: fixed at the `ScreenIdentityHeader`
level (see below) rather than locally, since the display-title
`maxFontSizeMultiplier` law applies to every screen using it.

**C — Today (office, spec §9).** Instrument kept; its overline now reads
`model.action.loadNumber ?? 'NEXT'` — one grammar for every office role,
replacing three role-flavored overlines ("NEXT DECISION" / "NEXT FINANCIAL
CHECK" / "CURRENT FOCUS", the latter two flagged as operational-copy-on-a-
financial-item by M-50). The caption line is no longer drawn, but its text
still feeds the button's accessibility label ("Next decision. {title}.
{detail}") since VoiceOver benefits from the extra context even when it is
not printed. Four-cell stat strip deleted; "Loads" section shows 3-4 flat
rows (I used 4) sorted at-risk-first via a stable sort, followed by an
`ActionRow` "All loads" (replacing the hand-rolled text link). Accountant's
four-colour money strip (M-50) becomes exactly two ledger rows — Overdue,
COD due — each a plain label/value pair; a label turns amber only when its
OWN figure is positive, the amount itself never recolours (the existing
load-detail `MoneyRow` law, now applied here too). No coloured dot anywhere
on money.

**D — Today (driver, spec §9).** NEXT STOP instrument kept unchanged. M-34:
`nextStopSyncLine()` used to return the server's raw `reason` CODE verbatim
(`counts.reason` is `"inspection_missing"`, not prose — confirmed by reading
`driver-outbox-contract.ts`/`inspection/repository.ts`'s `OfflineLoadSummary`
type, where `reasonError` is the actual prose field and `reason` is always
the machine code). Fixed by mapping through `refusalCopy(reason)?.headline`
first, then `reasonError` (the server's own prose), and only then the
generic "Needs attention" — a snake_case token can no longer reach the
screen in either the `blocked` or `needsAttention` branch (both were
affected). PTI card is now a flat `ActionRow` — this needed a new
`exceptionWord` prop on the shared `ActionRow` (additive) since no existing
prop could carry a second colour on the detail line. Route queue: dropped
the enclosing `surface`-filled card (matches the "no card wrap, whitespace
only at section boundaries" rule the app's own `operations-today-screen.tsx`
comment already states) and replaced the COD chip (`actionSoft` fill +
`warning` text — an S3 hue-collision) with a plain amber word. Pay and COD:
two ledger rows mirroring the driver-earnings `reconcileBlock` pattern
(label meta/muted or warning, value numeric/ink, one hairline above the
block); the "Active loads" count is gone along with the strip.

**E — Rhythm (spec §8).** Fixed the two screen-level container literals I
own: `operations-screen.tsx`'s `listContent` and `operations-today-
screen.tsx`'s `content` now use `mobileLayout.screenGutter` /
`.sectionGap` / `.bottomClearance` instead of `18`/`26`/`124`. `today-
screen.tsx`'s content block already used the tokens. Did not add the
app-wide "no literal paddingHorizontal/paddingBottom in content/container
keys" guard test the spec sketches — see SKIPPED.

**F — Contracts.** New: `load-row-contract.ts`, `operations-queue-
contract.ts`. Extended: `operations-today-contract.ts` (`accountantLedgerRows`,
risk-sorted `watchRows`), `today-next-stop-contract.ts` (`refusalHeadline`,
`reasonError`), `domain/today.ts` (`TodayAction.loadNumber`). All have zero
React/React-Native imports and are asserted in node.

---

## TESTS (name — what reddened)

- `today-next-stop-contract.test.ts` › "reports a blocked command first, with
  its MAPPED headline — never the raw reason code" — reddens against the old
  `nextStopSyncLine`, which returned the literal string `"inspection_missing"`.
- `today-next-stop-contract.test.ts` › "maps a recognized refusal reason to
  its driver-facing headline, never the snake_case code" — reddens against
  the old code (returned `"insufficient_evidence"` verbatim).
- `today-next-stop-contract.test.ts` › "falls back to the server's own prose
  when this build has no copy for the reason" — the old `NextStopSyncCounts`
  had no `reasonError` field at all; this exercises the new fallback chain.
- `today-next-stop-contract.test.ts` › "never renders a raw snake_case token
  when there is no copy AND no server prose" — pins the M-34 fix's floor.
- `operations-today-contract.test.ts` › "sorts an at-risk load ahead of
  ordinary ones, even from further back in the list" and "preserves relative
  order among loads of the same risk rank" — reddens against the old
  `watchRows`, which never sorted (plain `slice`).
- `operations-today-contract.test.ts` › `accountantLedgerRows` (3 tests) —
  new function, new tests.
- `today.test.ts` › "carries the load number for the instrument overline …
  null with no load" — new `TodayAction.loadNumber` field.
- `load-row-contract.test.ts` (17 tests) — new module in full: date-range
  formatting, exception-word precedence (delay reason wins over COD, COD
  clears on delivery), and the row's title/meta/money assembly.
- `operations-queue-contract.test.ts` (3 tests) — new module in full.

All pre-existing tests in files I touched (`today-next-stop.guard.test.ts`,
`stop-action-hitslop.guard.test.ts`, the rest of `operations-today-
contract.test.ts`, `typography-guard.test.ts`) still pass unmodified in
behaviour, only updated where the guard's own allowlists needed to shrink.

---

## GATES (verbatim tails, run from `apps/mobile`)

### `npm run typecheck`
```
> @billingclerk/mobile@1.0.0 typecheck
> tsc --noEmit
```
(clean, no output)

### `npx vitest run`
```
 Test Files  2 failed | 155 passed (157)
      Tests  1 failed | 2690 passed (2691)
   Start at  02:05:10
   Duration  3.04s (transform 2.57s, setup 0ms, collect 8.44s, tests 1.62s, environment 13ms, prepare 4.92s)
```
The 2 failing files are **not mine**: `src/screens/stop-closeout-screen.guard.test.ts`
(`stop-closeout-screen.tsx` shows as locally modified by a sibling builder —
`git status` confirms `M apps/mobile/src/screens/stop-closeout-screen.tsx`)
and `src/lib/expense-recovery.test.ts` (money/expenses domain, a different
builder's area; fails to even parse as a suite — 0 tests collected). Neither
file is in my ownership; every test in every file I own or created passes.

### `npm run lint`
```
> @billingclerk/mobile@1.0.0 lint
> eslint .

/Users/usaid/Developer/BillingClerk/apps/mobile/src/screens/inspection-status.tsx
  4:40  warning  'StatusIndicator' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)
```
Not my file; a warning, not an error; 0 errors overall.

### `npm run check:loc`
```
> @billingclerk/mobile@1.0.0 check:loc
> node scripts/check-loc.mjs

src/screens/inspection-screen.tsx: 614 lines exceeds 600
```
Exit code 1. Not my file — `git status` shows `M src/screens/inspection-screen.tsx`,
a sibling builder's in-progress edit (14 lines over the 600 ceiling). Every
file I authored or edited is well under the limit (largest is `mobile-
components.tsx` at 551 lines, unchanged in size by my edits beyond a few
lines).

---

## SKIPPED

- **`trip-today-instrument.tsx`**: not touched. It's on my ownership list and
  carries 8 `<Text>` with zero `maxFontSizeMultiplier` (S8), but nothing in
  spec §9's per-screen targets names it beyond "keep", and the screenshots/
  findings don't flag a live defect on it. Left alone to stay inside budget;
  flagging for a follow-up sweep.
- **App-wide rhythm guard test** (spec §8's suggested "no numeric
  paddingHorizontal/paddingBottom literal in content/container style keys"):
  not added. It would need to scan every screen in `src/screens`, most of
  which other builders own and many of which are still mid-migration (money
  screens, inbox, team, etc.) — adding it now would either fail immediately
  against files outside my control or need a LEGACY_EXEMPT list I have no
  visibility into populating correctly. Fixed the two literal instances in
  files I actually own instead.
- **Replacing `ScreenIdentityHeader`'s badge internals with the literal
  `StatusIndicator` component**: the existing badge (bordered `surface` chip
  + dot + word) already satisfies "dot+word, never a filled pill" visually:
  it's a bordered chip on `surface`, not a saturated fill. Restructuring it
  to literally compose `<StatusIndicator>` was judged higher-risk (more
  callers to re-verify: `pti-checklist-screen`, `pti-review-screen`,
  `stop-workspace-screen`, `pti-history-screen`, `design-system-gallery-
  screen`, `pti-defects-screen`, `money-screen`, `stop-closeout-screen`,
  `more-screen` all use it) for no visible change, so left as-is.
- **M-49** (dispatcher sees duplicate Dispatch/Loads tabs): a role-navigation
  concern (`nativeTabsForRole`), not one of my owned files. Not touched.
