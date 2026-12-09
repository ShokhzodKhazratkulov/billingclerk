# B1-office — slop-fix wave, 2026-09-08

Package: office screens (owner/admin/dispatcher/accountant/read-only). Worktree
`/Users/usaid/Developer/BillingClerk-wt/mobile-slop-0908`, branch
`mobile/slop-fixes-0908`. No commits made — this report is the pickup list for
the coordinator.

## Items

### B1-1 — Money/Billing empty state was one developer sentence
**Root cause**: `office-money-screen.tsx`'s demo branch rendered a lone muted
`<Text>Demo has no ledger.</Text>` with nothing else, and the header's
`subtitle` was `officeMoneyMeta(null)` → `''`, so it was also the only tab
header with no meta line. `money-screen.tsx`'s "no finance access" state and
`team-screen.tsx`'s empty roster each had their own separate one-off
treatment (a `FieldAlert`, and a centred `<Text>`).

**What changed**: new `src/design/empty-state.tsx` — `EmptyState({ title,
detail?, action? })`, flat text under the header plus at most one `ActionRow`,
no illustration/icon tile/exclamation headline. Imported directly as
`@/design/empty-state` (did not touch `src/design/index.ts`, per the package
boundary). Used in:
- `money-screen.tsx` — `NoMoneyAccessScreen` now renders `EmptyState` instead
  of `FieldAlert` (same copy).
- `office-money-screen.tsx` — demo branch now renders the real "Expenses"
  `ActionRow` (the one action that exists regardless of ledger state) plus
  `EmptyState({ title: "No receivables", detail: "Nothing outstanding in this
  workspace." })`. Header `subtitle` is `isDemo ? 'Nothing outstanding' :
  officeMoneyMeta(summary)` so the tab always carries a meta line. The word
  "Demo" no longer appears anywhere in rendered copy.
- `team-screen.tsx` — the roster's true-empty branch (not loading, not
  unavailable) now renders `EmptyState({ title: "No drivers yet" })`,
  left-aligned under the header instead of centred; the driver count stays in
  the header `subtitle` exactly as before.

**Deviation from the brief**: the item text says the office-money body should
carry "Statement, Expenses" ActionRows. Only "Expenses" is a real action on
this screen (`expensesRoute()`); "Statement" is the driver-earnings screen's
concept (`latestSettlementRoute()`), not office money's. I did not invent a
dead "Statement" row with no destination — included Expenses only.

**Proving tests**: `src/design/empty-state.test.ts` (guard: no icon import, no
literal fontSize/fontWeight/hex, at most one ActionRow, no
headline-with-exclamation). `src/screens/empty-state-usage.guard.test.ts`
(all three screens import and render `EmptyState`, none renders a `badgeLabel`
any more, office-money-screen never spells "Demo" in JSX text, team-screen
keeps the driver count in the header `subtitle`).

**How it reads now**: Money/Billing in demo mode shows the header with
"Nothing outstanding", an Expenses row, and a plain "No receivables" empty
state — no stray developer sentence, no silent tab header.

### B1-2 — Role badge on the header
**Root cause**: `money-screen.tsx:43`, `office-money-screen.tsx:78`,
`team-screen.tsx:171` all passed `badgeLabel={ROLE_LABELS[profile.role]}` —
`ScreenIdentityHeader`'s own doc comment says the badge is for a real status,
never an identity label.

**What changed**: removed `badgeLabel`/`badgeAccessibilityLabel`/`badgeTone`
at all three call sites (the header already renders with no badge at all when
omitted — package A widened the prop to optional). `ROLE_LABELS` import
dropped from all three files (it was only used for the badge).

**Proving test**: `empty-state-usage.guard.test.ts` asserts none of the three
files contains `badgeLabel=`.

**How it reads now**: no filled "Owner"/"Accountant" pill on Money, Billing,
or Team headers.

### B1-3 — Filter chip pluralization ("At risk, 1 loads")
**Root cause**: `operations-queue-header.tsx:108` built the accessibility
label with a bare `${counts[value]} loads`, always plural.

**What changed**: moved `FILTERS`/`LoadFilter` into
`operations-queue-contract.ts` (zero-RN file) and added `loadsCountLabel`
(0/1/n → "0 loads"/"1 load"/"n loads", same shape as
`NEXT_STOP_COPY.waiting`) and `queueFilterAccessibilityLabel`.
`operations-queue-header.tsx` now re-exports `FILTERS`/`LoadFilter` from the
contract (so `operations-screen.tsx`'s existing import keeps working) and
calls `queueFilterAccessibilityLabel(value, counts[value])`.

**Proving test**: `operations-queue-contract.test.ts` — `loadsCountLabel`
(0/1/2/11) and `queueFilterAccessibilityLabel` cases.

**How it reads now**: "At risk, 1 load" / "Delivered, 1 load" / "All, 0
loads".

### B1-4 — Dispatcher's Dispatch and Loads tabs opened the identical screen
**Root cause**: `role-navigation.ts` — `loads.visible = role !== 'owner' &&
role !== 'admin'` while `operations.visible` already included dispatcher; both
tabs render `OperationsScreen` (verified: `src/app/(tabs)/loads/index.tsx` and
`.../operations/index.tsx` both `export default OperationsScreen`).

**What changed**: `loads.visible = !operationsRole` (excludes dispatcher too,
not just owner/admin).

**Proving test**: `role-navigation.test.ts` — new `describe('a role never
gets two tabs open onto the same screen module')`: `tabs.loads.visible &&
tabs.operations.visible` is false for every role, and dispatcher's visible
set is `['operations', 'inbox', 'team', 'more']`. Updated the two existing
assertions that had baked in the old (buggy) dispatcher tab set.
`initialTabForRole('dispatcher')` still resolves to `'operations'` (verified,
unaffected — `today` was already the only tab dispatcher had hidden ahead of
`operations` in `TAB_BAR_ORDER`).

**How it reads now**: dispatcher's tab bar is Dispatch / Inbox / Drivers /
More — one door into the dispatch board, not two.

### B1-5 — Read-only's tab says "Overview", the screen H1 says "Today"
**Root cause**: `nativeTabsForRole`'s `today.label` computed `role ===
'readonly' ? 'Overview' : 'Today'` inline; `operations-today-screen.tsx`
hardcoded `title="Today"` — two independent literals, one authority missing.

**What changed**: extracted `todayTitleForRole(role)` in `role-navigation.ts`,
used by both `nativeTabsForRole`'s `today.label` and
`operations-today-screen.tsx`'s `ScreenIdentityHeader title`.

**Proving test**: `role-navigation.test.ts` — `todayTitleForRole` reads
"Overview" for read-only / "Today" otherwise, and is the SAME word
`nativeTabsForRole(role).today.label` renders, for every role.

**How it reads now**: read-only's tab and H1 both say "Overview"; every other
office role's tab and H1 both say "Today".

### B1-6 — Midnight instrument: repeated load number, fake Open chip
**Root cause**: `operations-today-screen.tsx`'s `FocusInstrument` set
`overline={model.action.loadNumber ?? 'NEXT'}` (load number) AND
`title={model.action.title}` (already `"Review load BC-10476"`, containing
the load number again) — two of three slots repeating the same fact — plus a
`styles.openButton` plain `View` inside the already-tappable
`FieldPressable` card, and a local literal
`instrumentTitle: {fontSize:25, fontWeight:'800', letterSpacing:-0.45}`.

**What changed**: new `focusCardModel(role, action, loads)` in
`operations-today-contract.ts` builds the card from the SELECTED load
(resolved via `action.loadId` from the `loads` array already on the screen —
`domain/today.ts` still owns WHICH load is next; this only reshapes how that
one load is described):
- `eyebrow` = the reason ("At risk" when `delayReason` is set, else the plain
  status) — never the load number.
- `title` = decision verb (Review/View, same words `domain/today.ts` already
  uses) + load number + route, e.g. "Review BC-10476 · Baltimore, MD →
  Charlotte, NC" — the ONLY slot carrying the load number.
- `meta` = the deciding fact: `"{delayReason} since {pickupDate}"` when at
  risk (e.g. "Auction release pending since Jul 26"), else `"{status} ·
  {route}"`.
Falls back to `action.title`/`action.detail` when there is no load (empty
scope). The screen's `FocusInstrument` dropped the hairline footer and fake
"Open" button — the whole card is the target, trailing `chevron.right`. The
literal `instrumentTitle` style is gone; the title now uses
`mobileTypography.titleLarge` (its `SINGLETON_ALLOWLIST` entry in
`typography-guard.test.ts` — a file I do not own — is now inert; per that
guard's own comment a stale entry is harmless and the test asserts nothing
about it existing).

**Proving tests**: `operations-today-contract.test.ts` —
`describe('focusCardModel')`: no slot repeats the load number more than once
across eyebrow/title/meta; eyebrow/meta for an at-risk load; Review vs View by
role; the no-load fallback.

**How it reads now**: "At risk / Review BC-10476 · Baltimore, MD → Charlotte,
NC / Auction release pending since Jul 26 ›" — one card, one tap target, no
repeated load number, no dead-looking internal button.

### B1-7 — Two load-row grammars for the same object
**Root cause**: Today's "Loads" rows (`watchRows`/`WatchListRow`) used
title=ID, meta=route, trailing=uppercase status word — a different grammar
from Dispatch's `LoadVehicleRow` (title=ID+route, meta=status+vehicle+driver+
dates, trailing=money).

**What changed**: Today now renders `LoadVehicleRow` (from `@/design`,
unmodified — package A owns its props) via a new `todayLoadRows(loads,
limit)` in the contract (same at-risk-first stable sort the old `watchRows`
used, returning `MobileLoad[]` instead of a screen-local row shape), capped at
`LOAD_ROWS_LIMIT = 4`, `money: load.grossRateCents`, `showDriver: true` — the
same office-role wiring `operations-screen.tsx` already uses for Dispatch.
The old `watchRows`/`WatchRow`/`watchListDetail` are deleted (no remaining
references anywhere in the tree — checked). The "Loads" section meta changed
from `watchListDetail` ("4 of 5") to `loadsSectionMeta(loads.length)` →
"5 loads" (thin wrapper over `loadsCountLabel` from B1-3, reused across
files).

**Proving tests**: `operations-today-contract.test.ts` — `todayLoadRows`
(cap, at-risk-first, stable order) and `loadsSectionMeta` (0/1/n).

**How it reads now**: Today's Loads rows are pixel-identical in grammar to
Dispatch's rows — same title/meta shape, trailing money instead of a bare
status word (status now prefixes the meta line, via `loadRowModel`, package
A's file). Section header reads "5 loads", not "4 of 5".

### B1-8 — "All loads" landed pre-filtered to Active (looked identical to Dispatch)
**Root cause**: the row pushed to `mobileRoutes[loadListRouteForRole(role)]`
with no filter, landing on `OperationsScreen`'s own default (`'Active'`).

**What changed**: the row now pushes `{ pathname: loadListRoute, params:
{ filter: 'All' } }`. `operations-screen.tsx` reads `useLocalSearchParams<{
filter?: string }>().filter`, validates it against the real filter set via a
new `resolveQueueFilterParam` (operations-queue-contract.ts — array-param
handling, rejects unknown values, returns `null` rather than guessing a
default), and applies it by **adjusting state during render** (comparing
against the last-applied param and calling `setFilter` in the render body,
not inside a `useEffect`) rather than an Effect — `react-hooks/set-state-in-effect`
flagged the Effect version as a cascading-render anti-pattern; this is React's
documented alternative for syncing state to a changing external value, and
avoids the extra render `useEffect` would cost given both `operations` and
`loads` routes keep this same screen instance mounted as tabs.

**Proving test**: `operations-queue-contract.test.ts` —
`resolveQueueFilterParam`: known value, array-param (first entry), unknown/
missing → `null`.

**How it reads now**: tapping "All loads" from Today lands on Dispatch with
the "All" chip selected and all 5 loads visible, not silently re-showing the
3-of-5 Active default.

### B1-9 — Accountant Today: Overdue and COD due both amber
**Root cause**: `accountantLedgerRows` warned a row whenever ITS OWN metric
value was positive — true for both Overdue and COD due simultaneously in the
demo data, so neither read as the exception (spec §4: amber rationed to
needs-you-now).

**What changed**: `accountantLedgerRows` now takes `loads` as a second
argument. Overdue keeps the "warn whenever positive" rule (an invoice already
past due is actionable the moment it exists — no per-load computation
needed). COD due is amber only when at least one COD load has actually been
**Delivered** with `codAmountCents > 0` still outstanding — the collection
point (delivery) already happened, read off the load's own server-set
`status`, never a client-side `new Date()` comparison (the same discipline
`office-money-contract.ts`'s `oldestOverdue` documents — no re-deriving a
staleness fact the server already knows). Before delivery, COD due stays
`muted`: real money to expect, not yet something to chase. Demo data's only
COD load (`load-002`, status `Pending`) is exactly this case, so the fixture
now shows Overdue amber / COD due muted.

**Proving tests**: `operations-today-contract.test.ts` — Overdue warns on its
own positive figure; COD due muted while `Pending`, amber once `Delivered`
with cash outstanding; both-key/one-key omission cases retained.

**How it reads now**: on the demo data, "Overdue" is amber, "COD due" is
muted — one exception, not two.

### B1-10 — Load detail: Activity was the only carded section
**Root cause**: `operations-activity-panel.tsx` — `styles.timeline` carried
`backgroundColor: palette.surface` (inline) plus `borderRadius:
mobileRadius.card` / `borderCurve: 'continuous'`, while Handoff notes and
Financials are flat rows on the canvas.

**What changed**: dropped the fill and radius; kept the horizontal
`paddingHorizontal: 14` inset. Dot + hairline rows now sit directly on the
canvas like every other section.

**Proving check**: `mobileRadius` import in the file is still used (the
per-event dot), confirmed no unused-import lint error; ran the full gate
suite (tsc/eslint/vitest/loc/brand) after the change — clean. This is a
one-line visual style removal with no logic to unit-test; not adding a
dedicated test would be proportional here, but I did grep to confirm no
other file reads `operations-activity-panel`'s exported style constants
(none are exported).

**How it reads now**: Movement, the compact inspection line, Activity,
Handoff notes, and Financials are all flat sections on one canvas — no single
carded island partway down the screen.

### B1-11 — Load-detail compact inspection line described what an inspection IS, not its state
**Root cause**: `inspectionSectionContent`'s compact-mode body always
returned the literal `'Guided photos, condition notes, damage, and
signature'` whenever `load.inspection` was null — which is EVERY time compact
mode fires (compact mode's own condition requires `vehicles.length === 0 &&
inspection === null`), so this was a fourth uppercase overline reading the
same generic sentence on every load that ever hit it, never this load's
actual state. Separately, the prominent branch's body appended `"· saved
evidence remains available offline"` unconditionally whenever `load.inspection`
existed, regardless of whether anything was actually queued.

**What changed**: new `compactInspectionLabel(load, phase)` reads
`load.inspections?.[0] ?? load.inspection ?? null` (the same plural-then-
singular fallback order `isVehicleSigned` in `domain/vehicle-progress.ts`
already uses, since the singular field is guaranteed null whenever compact
mode fires — the plural array is the only way this line can ever say
anything but "Not started"), and returns:
- **"Not started"** — no record at all.
- **"Due"** — a record exists but this phase's `*SignedAt` is null.
- **"Signed {date} · {driver name}"** — this phase's `*SignedAt` is set
  (driver name from `load.driver?.name`, since `MobileInspectionSummary`
  carries no signer field of its own).
All in `label` sentence case, per the item.

`inspectionSectionContent` gained a third parameter, `hasUnsentEvidence:
boolean` — the prominent branch's offline clause now appends only when true.
The caller (`load-detail-screen.tsx`) computes it from
`useOfflineSync().loadIntents[load.id]?.length > 0` — the SAME
per-load-scoped queue the offline sync provider already exposes, so no new
plumbing was needed.

**Proving tests**: `load-detail-contract.test.ts` — new `describe('the
compact line reads STATE...')` covering all three states (Not started / Due /
Signed date · driver), and the offline-clause gating test (`true` → clause
present, `false` → clause absent) on the prominent branch. All pre-existing
`inspectionSectionContent` tests updated for the new 3-arg signature.

**How it reads now**: a load with no inspection record reads "Not started"
instead of a paragraph about what guided photos are; a load whose queue is
actually empty no longer claims evidence is "available offline" when there is
nothing offline to be available.

### B1-12 — Route rail completed/exception booleans
Per the coordinator's mid-task update: package A's `TimelineStop` (in
`operational-components.tsx`) now takes optional `completed`/`exception`
booleans (green only once completed, amber only for a real exception, muted
otherwise). Wired directly — not left as a standby function:

**What changed**: `timelineRailStops` in `load-detail-contract.ts` now calls
a new `timelineStopAccountability(load)` and passes `completed`/`exception`
into both the pickup and delivery `TimelineStop` objects.
`timelineStopAccountability`:
- `completed` — for a legacy single-VIN load (`vehicles.length === 0`),
  reads `load.inspection?.pickupSignedAt` / `deliverySignedAt` directly (the
  coordinator's suggested source). For a multi-vehicle load, requires EVERY
  assigned vehicle to be signed-or-waived for that leg, via the SAME
  `isVehicleSigned`/`isVehicleWaived` helpers `domain/vehicle-progress.ts`
  already uses elsewhere on this screen (a single-vehicle proxy would
  under-report a multi-car load as done after the first car).
- `exception` — the load's own `delayReason`, carried on the **pickup** leg
  only (a delivery leg is never "the reason" for a pickup problem).
Updated the stale doc comment on `timelineRailStops` that claimed the dot
tone was "a rendering law fixed by `kind`" — that law moved to the rail
component itself.

**Proving tests**: `load-detail-contract.test.ts` — new
`describe('timelineStopAccountability')` (legacy single-VIN reads its own
record; multi-vehicle requires every vehicle; exception rides pickup only),
plus two new `timelineRailStops` cases confirming the rail objects carry
exactly what `timelineStopAccountability` computes for the same load.

**How it reads now**: the pickup dot on an at-risk, unsigned load is amber
(exception outranks completion); a delivered leg with all evidence signed is
green; everything else is the quiet muted dot.

### B1-13 — Accountant's Loads tab (DEFERRED, per brief)
Not rebuilt — recorded as deferred (S3) as instructed. `accountant__loads__light.png`
shows the dispatcher's list with no billing state. Intended design: replace
the Active/At risk/Delivered/All filter chips with Unbilled / Sent / Overdue /
Paid, and trailing = the receivable amount instead of the gross rate. This
needs a billing-status-per-load concept that does not exist on `MobileLoad`
today (only `invoiceStatus`/`dueDate`/`paidAmountCents`, which map to some but
not all of those four buckets) — a bigger contract change than this wave's
budget, and touches `operations-screen.tsx`/`operations-queue-header.tsx`
filter semantics shared with every other role, so it needs its own slice
rather than a quick patch inside this pass.

## Gate table (run from `apps/mobile`, full-tree final pass)

| Gate | Result |
| --- | --- |
| `npx tsc --noEmit` | EXIT=0 |
| `npx eslint .` | EXIT=0 (1 pre-existing warning in `src/screens/stop-workspace-contract.test.ts`, a file I never touched — `git status` confirms it is not mine) |
| `npx vitest run` | EXIT=0 — 176 files / 3129 tests passed |
| `node scripts/check-loc.mjs` | EXIT=0 — 510 files, max 600 |
| `node scripts/sync-brand-tokens.mjs --check` | EXIT=0 |

All touched-file targeted vitest runs (`empty-state.test.ts`,
`empty-state-usage.guard.test.ts`, `operations-queue-contract.test.ts`,
`operations-today-contract.test.ts`, `load-detail-contract.test.ts`,
`role-navigation.test.ts`) were also run in isolation while iterating; all
green.

## Files touched

- `src/design/empty-state.tsx` (new)
- `src/design/empty-state.test.ts` (new)
- `src/screens/empty-state-usage.guard.test.ts` (new)
- `src/screens/money-screen.tsx`
- `src/screens/office-money-screen.tsx`
- `src/screens/team-screen.tsx`
- `src/screens/operations-queue-contract.ts`
- `src/screens/operations-queue-contract.test.ts`
- `src/screens/operations-queue-header.tsx`
- `src/navigation/role-navigation.ts`
- `src/navigation/role-navigation.test.ts`
- `src/screens/operations-today-screen.tsx`
- `src/screens/operations-today-contract.ts`
- `src/screens/operations-today-contract.test.ts`
- `src/screens/operations-screen.tsx`
- `src/components/operations-activity-panel.tsx`
- `src/screens/load-detail-screen.tsx`
- `src/screens/load-detail-contract.ts`
- `src/screens/load-detail-contract.test.ts`

Not touched: `src/design/index.ts` / any other `src/design/*` file besides
the new `empty-state.tsx`+test (package A's), `today-screen.tsx`,
`today-next-stop*`, `more-screen.tsx`, `inbox-screen.tsx`,
`conversation-screen.tsx`, `src/navigation/routes.ts` (the "All loads" filter
is passed as a query param on the existing route strings, not a new route
helper — avoided touching a shared file no other package named for me).

## Uncertainty for the coordinator/Codex to review

1. **B1-1 "Statement" ActionRow** — not added; only "Expenses" exists on the
   office money screen. Confirm this reading is correct before considering
   the item fully closed.
2. **B1-9 COD-due amber rule** — I defined "past its collection date" as
   `status === 'Delivered' && codAmountCents > 0` (no client-side date math,
   consistent with the rest of the app's server-truth discipline). If there
   is a real due-date field for COD collection I don't know about, this
   should be revisited.
3. **B1-6 `typography-guard.test.ts` allowlist entry** — I did not remove
   `'screens/operations-today-screen.tsx#instrumentTitle'` from
   `SINGLETON_ALLOWLIST` (that file is package A's, not mine). It is now
   inert (matches nothing) but still present; worth a follow-up prune when A
   next touches that guard.
4. **B1-12 timing** — landed after package A's rail-prop report arrived
   mid-task; wired directly rather than left as "ready to pass", per the
   coordinator's explicit follow-up instruction.
