HAULSPAN MOBILE — CODE-LEVEL COMPOSITION AUDIT (DESIGN LENS)
Tree 754df038 · /Users/usaid/Developer/BillingClerk/apps/mobile · read-only
Every claim below is read off the source; no visual claims are made that the code does not force.

================================================================================
IDENTITY VERDICT
================================================================================
The TOKENS have a point of view. The SCREENS do not, and that gap is exactly what
the owner is seeing.

foundation.ts is a genuinely good document: one signal hue (Electric Blue), a
Midnight "instrument" chassis as the hero surface, three radii, fifteen type
roles, shadows rationed to floating elements, a real dark re-derivation on
carbon. It reads like a house style. But nothing enforces it at the composition
layer, so the app that renders is not that system — it is **two** systems bolted
together plus a layer of dashboard cosplay on top.

Concretely: the six money screens (money, office-money, driver-earnings,
load-finance, expenses, settlement-detail) use SignalCard / SignalAction /
StatusPill / SectionHeading on a 16pt gutter inside a bare ScrollView. The
sixteen operations screens use FieldScreen / FieldAction / ScreenIdentityHeader /
SectionHeader / StatusIndicator on an 18pt gutter. The overlap between those two
vocabularies is **zero** — verified by grep. Same app, two grammars, and the
money half is the older card-in-card one. On top of that sits a third thing: an
invented "HAULSPAN COMMAND / FLEET ONLINE" telemetry bar on the Loads tab whose
source comments literally read `{/* Studio Brand & Telemetry Bar */}`.

The memorable-thing anchor exists on paper — the Midnight route instrument, the
one blue signal, the four-slot brand mark — and is then diluted: the instrument
appears on 5 of ~35 routes, Electric Blue's soft container is used as a neutral
tint under amber and green content in seven places, and amber/green are spent on
decorative PICKUP/DELIVERY labels. What ships reads as a competent component kit
faithfully rendered, which is the exact definition of the slop the owner named.

VERDICT: strong token law, no compositional identity. Not a palette problem.

================================================================================
SYSTEMIC FINDINGS (ranked — the patterns that repeat)
================================================================================

S1 · TWO DESIGN SYSTEMS IN ONE APP
where — money half: src/screens/money-screen.tsx, office-money-screen.tsx,
driver-earnings-screen.tsx, load-finance-screen.tsx, expenses-screen.tsx,
settlement-detail-screen.tsx, cod-report-screen.tsx + src/components/signal-card.tsx,
section-heading.tsx, status-pill.tsx. Ops half: src/screens/today-screen.tsx,
operations-today-screen.tsx, trip-*.tsx, stop-*.tsx, pti-*.tsx, more-screen.tsx,
inbox-screen.tsx, team-screen.tsx + src/design/mobile-components.tsx.
why it reads as slop — grep confirms a hard split with no shared member. Money
screens never use ScreenIdentityHeader, SectionHeader, FieldAction or
StatusIndicator; ops screens never use SignalCard, SignalAction, StatusPill or
SectionHeading. Two headers, two section headings, two status idioms, two button
grammars, two gutters (16 vs 18), two scroll containers (raw ScrollView vs
FieldScreen). A user crossing from Today to Money crosses into a different app.
the fix — delete signal-card.tsx / section-heading.tsx / status-pill.tsx.
Migrate the six money screens onto FieldScreen + ScreenIdentityHeader +
SectionHeader + StatusIndicator + FieldAction. SignalCard's only unique value —
the toned callout — is already FieldAlert. One vocabulary, no exceptions.

S2 · A FABRICATED STATUS BADGE AND AN INVENTED BRAND BAR ON THE LOADS TAB
where — src/screens/operations-queue-header.tsx:52-75, :228
why it reads as slop — `FLEET ONLINE` with a green dot is hardcoded. It is
derived from no state, subscribes to nothing, and cannot ever say anything else.
Beside it, "HAULSPAN COMMAND" re-states the product name below a native tab bar
inside a screen that already has a title. The empty state promises "Checking
historical archive across all 1,600+ loads…" — a hardcoded number. The source
comments are `{/* Studio Brand & Telemetry Bar */}`, `{/* Floating Pill Search
Bar */}`, `{/* Segmented Queue Capsule Bar */}` — the names of visual gimmicks,
not of work. This block is the single loudest "AI slop" artifact in the tree, and
it sits on the tab dispatchers live in.
the fix — delete lines 52-75 entirely. Replace the 1,600+ string with the count
the search actually returned, or drop the clause.

S3 · SOFT-CONTAINER HUE NEVER MATCHES ITS INK (blue tint under amber content)
where — src/screens/load-detail-screen.tsx:205-207 (actionSoft fill + action
border + warning icon + warning text), :109-110 (actionSoft mark + warning icon);
src/components/app-gate.tsx:77-79 and :94-95 (actionSoft banner + warning icon);
src/screens/today-screen.tsx:386-392 (actionSoft COD chip + warning label);
src/screens/pti-today-card.tsx:70-73 (actionSoft card + warning glyph);
src/screens/team-screen.tsx:264-280 (actionSoft avatar + warning initials);
src/screens/more-screen.tsx:273-274 (infoSoft tile + action glyph).
why it reads as slop — `actionSoft` is the Electric-Blue container. Filling it
and then drawing amber content inside is a hue collision the token comments
explicitly forbid ("action… never used to communicate success, workflow status,
ground tint, or decoration"). Seven independent sites made the same wrong choice,
which means it is not a bug, it is an absent rule.
the fix — a `containerFor(tone)` helper in foundation.ts returning the matched
{fill, ink} pair (warningSoft+warningInk, dangerSoft+dangerInk, …). Ban raw
`actionSoft` as a fill anywhere the content is not an action. A lint/guard test
in the shape of `signal-tone.guard.test.ts` will hold it.

S4 · THREE ROUTE RAILS, THREE GEOMETRIES, THREE COLOUR RULES
where — src/components/load-card.tsx:41-55 (9pt dots, 2pt line, info→success);
src/design/operational-components.tsx:99-139 (8pt dots, 1pt connector, amber
PICKUP / green DELIVERY as *label text*); src/design/operational-components.tsx:
281-294 (10pt dot, hairline connector, faint label, colour on the *dot* only).
why it reads as slop — the route rail is this app's most repeated object and it
is drawn three different ways in two files. Worse, two of them spend amber and
green on the ordinary, non-exceptional pickup and delivery of every load, which
burns the two rarest signals in the system on decoration.
the fix — one `<RouteRail>` primitive in src/design/operational-components.tsx.
Dot 8pt, hairline connector, dots in `muted`/`ink`, label in `overline`+`faint`.
Amber/green appear on a rail only when that stop actually carries an exception.
Delete the other two.

S5 · THE ANDROID ICON MAPPER IS BUILT AND UNUSED (43 files vs 1)
where — src/components/symbol-view.tsx exists and maps ~100 SF names → Material
symbols. Exactly one file imports it: src/screens/load-detail-screen.tsx:11.
Forty-three .tsx files import `SymbolView` straight from `expo-symbols`.
why it reads as slop — on Android every icon in the app except load-detail's
bypasses the mapper. Seventeen SF names used in the tree have no Material
mapping at all (`point.3.filled.connected.trianglepath.dotted`,
`arrow.trianglehead.2.clockwise.rotate.90`, `bell.badge.fill`, `bell.slash.fill`,
`key.fill`, `iphone.and.arrow.forward`, `rectangle.stack.fill`,
`exclamationmark.icloud.fill`, plus the tab-name strings). Android parity is
claimed by the platform-copy layer and contradicted by the icon layer.
the fix — codemod the 43 imports to `@/components/symbol-view`, add the 17
missing map entries, and add an ESLint `no-restricted-imports` rule for
`expo-symbols` outside that wrapper.

S6 · "iPhone" HARDCODED IN 24 USER-FACING STRINGS WHILE A HELPER EXISTS
where — src/lib/platform-copy.ts:6 defines `platformDeviceName`. It is used in
exactly one place (src/screens/inbox-screen.tsx:79). Meanwhile literal "iPhone"
ships in: trip-overview-screen.tsx:155,184,187 · trip-stop-screen.tsx:260 ·
inbox-screen.tsx:143 · today-next-stop-contract.ts:28 · stop-workspace-contract.ts:
44,52,75 · stop-closeout-model.ts:74,108 · capacity-contract.ts:72 ·
inspection-components.tsx:314,319 · inspection-step-content.tsx:114,393 ·
cod-report-screen.tsx:58,231,361 · expenses-screen.tsx:365 ·
guided-inspection-camera-screen.tsx:275,292 · use-inspection-feedback.ts:47 ·
stop-feedback-actions.ts:74 · app-provider.tsx:459.
why it reads as slop — an Android driver is told his signed inspection is
"Saved on this iPhone". The fix already exists and was applied once.
the fix — replace all with `platformDeviceName` / `platformDeviceNamePossessive`;
guard test asserting no literal /iPhone/ outside platform-copy.ts.

S7 · NO SCREEN RHYTHM: 5 GUTTERS, 12 SECTION GAPS, 18 BOTTOM CLEARANCES
where — gutters: `mobileLayout.screenGutter` (18) in 4 screens, literal `18` in
8, `mobileSpacing[4]` (16) in 6, literal `16` in 2, `14` in 1. Section gap:
`mobileLayout.sectionGap` (26) in 4, literal 26 in 2, plus 28, 24, 20×2, 18×2,
16, 14, 13, 12×4, mobileSpacing[6]. Bottom clearance:
`mobileLayout.bottomClearance` (124) in 7, plus 140×6, 120×5, 124×2, 80, 72, 36,
32, 24, 20, 18×2, 16, 12, 10.
why it reads as slop — the tokens define the rhythm and roughly half the screens
ignore them. Scrolling between tabs, the left margin moves 2pt and the space
above the tab bar moves 68pt. That inconsistency is subconsciously legible and
is a large part of "generic".
the fix — every screen container: `paddingHorizontal: mobileLayout.screenGutter`,
`gap: mobileLayout.sectionGap`, `paddingBottom: mobileLayout.bottomClearance`.
Add a guard test forbidding numeric literals in a `content:` style block.

S8 · DYNAMIC-TYPE PROTECTION IS COVERED ON HALF THE APP
where — screens with 0 `maxFontSizeMultiplier` despite 8-19 `<Text>` each:
trip-overview-screen.tsx (19), cod-report-screen.tsx (19), expenses-screen.tsx
(17), office-money-screen.tsx (16), load-finance-screen.tsx (12),
inbox-screen.tsx (12), trip-stop-task-section.tsx (11),
operations-queue-header.tsx (11), trip-stop-screen.tsx (10),
pti-checklist-screen.tsx (9), trip-today-instrument.tsx (8), pti-today-card.tsx
(8), conversation-screen.tsx (8), load-card.tsx (8), pti-defects-screen.tsx (7),
workspace-switcher.tsx (6), pti-item-row.tsx (6), pti-success-screen.tsx (5).
settlement-detail-screen.tsx has 3 of 30.
why it reads as slop — foundation.ts:275-293 documents at length that the ONLY
protection against clipping is `maxFontSizeMultiplier`, then half the app omits
it. Combined with fixed heights (trip-today-instrument `open` minHeight 44,
team-screen `driverRow` minHeight 106, pti-today-card `card` minHeight 84,
operations-queue-header `riskCounter` minHeight 54) this is a real clipping risk,
not a theoretical one.
the fix — a shared `<AppText>` that defaults `maxFontSizeMultiplier` per type
role (1.8 body/meta, 1.65 titles, 1.4 hero money), and forbid bare `<Text>` in
screens via lint.

S9 · MIGRATION ALIASES ARE STILL LOAD-BEARING + 56 AD-HOC fontSize LITERALS
where — aliases still in use: `cardDetail` ×6, `microLabel` ×5, `screenTitle` ×3,
`caption` ×2, `labelStrong` ×2, plus bigMoney, cardHeading, subtitleBold,
fieldText, detailStrong, strongDetail, labelBold ×1 each (foundation.ts:324-357
says they exist only until the screen sweeps land). Ad-hoc literals: 56, led by
inspection-components.tsx (14), mobile-components.tsx (9),
inspection-screen.styles.ts (5), camera-evidence-capture.tsx (4),
vehicle-waiver-sheet.tsx (4).
why it reads as slop — the "15 roles, no more" law is enforced only against a
40th *object*, not against a raw number. mobile-components.tsx itself — the file
that publishes the roles — draws nine of its own literals (alertTitle 14/800,
actionText 14/800, statusText 10/800, moneyLabel 10/700, identityBadgeText
12/700 …). The system does not follow its own scale.
the fix — resolve the aliases at call sites and delete them; fold the nine
mobile-components literals into real roles (`actionText` → `bodyStrong`,
`alertTitle` → `label`, `statusText`/`moneyLabel` → `overline`). Extend
typography-guard to fail on `fontSize:` literals outside foundation.ts.

S10 · THREE DIFFERENT TREATMENTS FOR "THE BIGGEST MONEY NUMBER"
where — office-money-screen.tsx:261 (`bigMoney` = 34/800/-1) AND :272 (local
26/900/-0.8) on the same screen; expenses-screen.tsx:467 (local 30/900/-1);
load-finance-screen.tsx:307 + driver-earnings-screen.tsx:301 +
settlement-detail-screen.tsx:419 (`heroValue` 34/800/-1).
why it reads as slop — money is the thing this app is for, and its hero number
has four type treatments across five screens including two on one screen. Three
of them are local literals with a `§S6 singleton` comment excusing them.
the fix — one `heroValue` role, everywhere, no local money type. The screens that
need a smaller secondary money figure use `numeric`.

S11 · STACKED FULL-WIDTH PRIMARY BUTTONS — NO HIERARCHY AT THE DECISION POINT
where — src/screens/pti-success-screen.tsx:155-170 (Send now / Done / View
inspection history — three 52pt slabs, first two identical `primary` tone);
src/screens/stop-workspace-screen.tsx:370-407 (primary action + closeout +
"Report problem" — three slabs); src/screens/trip-overview-screen.tsx:148-232
(instrument action, then Review updated Trip, then Retry Trip actions);
src/screens/stop-closeout-screen.tsx:255-327 (Try again / Report COD / complete).
why it reads as slop — "one primary thing per screen" is violated at exactly the
moments that matter: the closeout, the stop, the signed inspection. Three equal
slabs is the visual signature of a generated form, and it forces the driver to
read three labels while standing at a car.
the fix — one `primary` per screen; everything else becomes a flat chevron row
(the `ActionRow` pattern already in driver-earnings-screen.tsx:249-286) or a
text link. Where two real actions compete, the secondary is `tone="secondary"`
and half-width beside the primary.

S12 · DEAD-END AND DEAD COMPONENTS
where — src/screens/stop-workspace-screen.tsx:401-407: a full-width "Report
problem" FieldAction whose entire onPress is
`setMessage('Call dispatch from the load screen to report a problem.')` — a
primary-weight control that does nothing but print an instruction to go
somewhere else. And three whole components render nowhere in the tree (grep
confirms zero `<Component` sites): src/components/app-header.tsx,
src/components/metric-grid.tsx, src/components/load-card.tsx.
why it reads as slop — a button that tells you to use a different screen is the
purest possible tell of generated UI. Three orphan components (carrying their own
ad-hoc type scales and a third route rail) keep teaching the next author that
those idioms are current.
the fix — delete the Report problem action or wire it to the real report path;
delete the three dead files.

S13 · TWO CONTRAST FAILURES FROM PUTTING INSTRUMENT COMPONENTS ON LIGHT SURFACES
where — src/screens/pti-today-card.tsx:97-99: `<InstrumentLabel tone="route">`
on a card whose fill is `palette.actionSoft` (#EAEEFE). InstrumentLabel resolves
its ink to `routeInstrumentMuted` = #A9B1BB → ≈1.9:1 on that fill.
src/components/workspace-switcher.tsx:50: `<InstrumentLabel>` (default tone) on
the light `canvas` (#F6F7F8) → `instrumentMuted` #A9B1BB ≈1.9:1.
src/screens/conversation-screen.tsx:165-172: author label drawn in
`palette.action` (#2952F5) on a bubble filled with `palette.ink` (#10151C) ≈2.45:1.
why it reads as slop — mobile-components.tsx:340-350 carries a long comment about
having already fixed exactly this class of bug once. The component is only safe on
a Midnight chassis and nothing stops it being placed elsewhere.
the fix — make `InstrumentLabel` refuse (dev-warn) outside instrument surfaces,
or give it a `surface` prop it resolves ink against; on light surfaces use
`mobileTypography.overline` + `palette.muted`. Extend contrast-gate.test.ts to
cover these three pairs.

S14 · CHROME IS INCONSISTENT SCREEN-TO-SCREEN
where — tab stacks: today/loads/more/operations/team pass `headerShown={false}`
and draw their own big title; money and inbox keep the native header
(src/app/(tabs)/*/_layout.tsx). `TabStack` sets `headerLargeTitleEnabled: false`
while the root sets `headerLargeTitle: false` (two different option names, one
of which is likely inert) — src/components/tab-stack.tsx:19 vs
src/app/_layout.tsx:41. The custom big titles are themselves three different
components: `ScreenIdentityHeader` (10 screens), a hand-rolled `titleRow` in
team-screen.tsx:182-208 and inbox-screen.tsx:117-134, and a hand-rolled `hero` in
trip-overview-screen.tsx:97-118 / trip-stop-screen.tsx:187-210.
`HeaderFallbackBackButton` is wired on 7 routes and absent on
loads/[id]/stop/index.tsx, loads/[id]/stop/closeout.tsx, conversation/[id].tsx,
pti/defects.tsx — all of them deep-linkable.
why it reads as slop — headers are the first thing read on every screen and there
are four kinds. Back-button labels also disagree: "Loads", "Money", "Load",
"Earnings" hardcoded per route while the role can rename the tab.
the fix — one decision: every tab uses `headerShown={false}` + ScreenIdentityHeader,
or every tab uses the native large title. (Recommend the former — it is already
the majority and it is where the Midnight instrument identity lives.) Fold
team/inbox/trip heroes into ScreenIdentityHeader. Add the fallback back button to
the four missing routes. Derive back labels from `ROLE_TAB_LABELS`.

S15 · SHAPE AND CHIP LAW BREAKS
where — search input is `mobileRadius.pill` (operations-queue-header.tsx:300)
while every other input is `mobileRadius.control` (form-components.tsx:243,
conversation-screen.tsx:236). Filter chips are `pill`
(operations-queue-header.tsx:312) while availability chips (more-screen.tsx:546),
choice chips (form-components.tsx:253) and driver targets (inbox-screen.tsx:379)
are `control`. `filterSelected: { elevation: 2 }`
(operations-queue-header.tsx:318-320) puts an Android-only shadow on a chip —
violating "shadows are ONLY for elements floating above the canvas"
(foundation.ts:372-376) and having no iOS counterpart, so the two platforms
disagree about whether selection is elevated.
the fix — inputs and chips are `control`, full stop. Delete the elevation;
selection is carried by `selectedChip` fill, which is already there.

S16 · MISCELLANEOUS ROLE MISUSE THAT REPEATS
- `mobileTypography.numeric` (18/700 tabular) used as the *title* of an empty
  state in three places: operations-queue-header.tsx:335, team-screen.tsx:518,
  inbox-screen.tsx:373. Tabular numerals on a sentence.
- `overline` used *below* a title as a subtitle: sign-in-screen.tsx:53-57,
  trip-overview-screen.tsx:100 ("CURRENT TRIP" under a header already titled with
  the trip number), load-detail-screen.tsx:178 ("ACTIVE LOAD" above the load
  number the native header already shows).
- Overline + title + subtitle + meta four-deep stacks: today-next-stop.tsx:111-141
  (label, load number, place, address, meta line), stop-workspace-screen.tsx:299-308
  (eyebrow, title, subtitle, badge).
the fix — `overline` is an *eyebrow* only, one per screen, never repeating what
the navigation bar already says. Empty-state titles use `cardTitle`.

================================================================================
PER-SCREEN FINDINGS
================================================================================

/(tabs)/today — driver (src/screens/today-screen.tsx)
- :113 [P1] — `title={`Morning, ${first}`}` is fixed regardless of clock; a driver
  opening at 21:00 is greeted "Morning". Fix: drop the greeting, title the screen
  with the thing that matters (the stop or the date).
- :216 [P2] — section title flips between "Today's numbers" and "Other work
  numbers" — a heading that describes the layout state, not the data. Fix: "Pay
  and COD".
- :459-473 [P2] — a three-cell hairline fact strip (Active / Active pay / COD)
  parked at the bottom of the screen with no action attached to any figure. This
  is the classic decision-free stat row. Fix: fold COD into the queue rows that
  actually carry it (the COD chip already exists at :386) and delete the strip.
- :386-392 [P1] — COD chip: `actionSoft` (blue) fill with `warning` (amber) text.
  See S3.
- :156-166 [P2] — "Route clear" empty instrument duplicates the Midnight
  instrument shape for a *nothing* state. An empty state does not need the hero
  chassis. Fix: flat `StatusIndicator` + one line.
- :448 [P2] — queue rows `minHeight: 68`; trip rail rows 68; more-screen role rows
  68; inbox rows 98; team rows 106; watch rows 46. Six list-row heights.

/(tabs)/today — office (src/screens/operations-today-screen.tsx)
- :63 [P1] — `subtitle={greetingForRole(role)}` prints "Keep the whole operation
  moving" / "Turn completed work into collected cash" directly under the user's
  name. Marketing copy at the top of a work tool. See COPY FIXES.
- :83-84 [P2] — SectionHeader `title="Current scope"` `detail="Live load data"`.
  Both describe the data pipeline, not the work. Fix: title "Loads", detail the
  actual scope ("Assigned to you", "Company-wide").
- :190 [P2] — instrument footer hint "Open the underlying load record" describes
  the UI. Fix: delete; the Open button says it.
- :334 [P2] — `instrumentTitle: fontSize 25/800/-0.45`, a 16th type role with a
  singleton comment excusing it. Fix: `titleLarge`.
- :86-101 [P2] — three stat cells with hairline dividers and a conditional tick
  dot. Honest, but still a decision-free stat row directly above the two rows it
  summarises. Fix: keep at most two figures, inline in the SectionHeader detail.

/(tabs)/loads and /(tabs)/operations (src/screens/operations-screen.tsx +
operations-queue-header.tsx) — the same screen is mounted at both routes
- queue-header:52-75 [P1] — "HAULSPAN COMMAND" + hardcoded "FLEET ONLINE" green
  badge. See S2. Delete.
- queue-header:228 [P1] — "across all 1,600+ loads" is a fabricated count. Fix:
  "Searching the archive…".
- queue-header:87-112 [P2] — bordered "At risk" counter box beside the title,
  duplicating the "At risk" filter chip's own count 40pt below it. Fix: delete
  the box; the chip already carries the number.
- queue-header:300 [P2] — pill-radius search input, the only pill input in the
  app. Fix: `mobileRadius.control`.
- queue-header:318-320 [P1 Android] — `elevation: 2` on the selected chip.
- queue-header:335 [P2] — empty-state title uses `numeric`.
- operations-screen:162 [P2] — `Haptics.selectionAsync()` on every row open;
  team-screen:82 and queue-header:144,167 use `impactAsync(Light)`. Two haptic
  vocabularies, neither routed through `triggerFieldHaptic`, so neither respects
  the reduce-motion check in interaction.ts:8.
- operational-components:99-139 [P1] — LoadVehicleRow stacks seven chip idioms in
  one row: id, uppercase customer badge, status *pill*, amber exception band,
  "NEXT ·" info band, icon-in-tinted-square vehicle, driver badge pill, COD chip.
  This is the badge-soup exemplar. Fix: id + route + one status dot + money;
  everything else on the detail screen.
- operational-components:102,107,121,125 [P1] — amber PICKUP and green DELIVERY
  labels on every ordinary load. Signal spent on decoration.

/(tabs)/money (src/screens/money-screen.tsx → office/driver)
- money-screen:31-38 [P2] — the no-access state is a SignalCard on a bare
  ScrollView with no screen title at all. Fix: FieldScreen + ScreenIdentityHeader
  + FieldAlert tone="info".
- office-money:62-64 [P2] — "Receivables and payment state from the company
  ledger." is a subtitle explaining where data comes from. Fix: delete or make it
  the ScreenIdentityHeader eyebrow.
- office-money:105-131 [P1] — the hero receivables card flips its whole surface
  between `warning` and `success` tone based on `overdueCents > 0`. A large green
  slab for "nothing overdue" is decorative use of the success signal, which the
  token law rations to terminal-good. Fix: flat hero number in `ink`; the overdue
  clause below it carries the amber, per the C-5 money law this app already
  follows in load-detail-screen.tsx:451-456.
- office-money:261 + :272 [P2] — two different hero money sizes on one screen.
- office-money:174-180 [P2] — an "Expenses" SignalAction card (icon-in-accent-
  square + title + detail + arrow) as a navigation row. driver-earnings-screen
  draws the *same* destination as a flat chevron ActionRow (:123-129). Two
  treatments for one link.
- driver-earnings:69-71 [P2] — "Finalized pay from the company settlement
  ledger." Same data-provenance subtitle pattern.
- driver-earnings:135-158 — NOT A FINDING; this hero (bare numeral, status as a
  dot, reconciling line-set) is the best money composition in the app. Preserve.

/(tabs)/inbox + /messages (src/screens/inbox-screen.tsx — mounted twice)
- :143 [P1] — "stored on this iPhone" hardcoded 64 lines after the same file
  correctly uses `platformDeviceName` at :79.
- :135-152 [P2] — up to three FieldAlerts can stack in the list header (error +
  pending + blocked), pushing every conversation off-screen. Fix: one banner,
  worst-state-wins.
- :373 [P2] — empty-state title uses `numeric`.
- :344 [P2] — conversation rows are 98pt cards with a 46pt tinted avatar; a
  message list is the one place a flat separated row is unambiguously right. Fix:
  flat rows + hairline separators, matching WatchListRow.
- :0 [P2] — zero `maxFontSizeMultiplier` across 12 `<Text>`.

/(tabs)/team (src/screens/team-screen.tsx)
- :192-194 [P2] — "Live assignment capacity and exceptions" as the subtitle, and
  repeated verbatim at :174 as the *loading* body. Feature-description copy.
- :196-207 [P2] — an "Available / Attention" count pair in the header whose
  numbers also appear as dots on every row below. Fix: delete; or keep only
  "Attention" and make it tappable to filter.
- :264-280 [P1] — avatar fill `actionSoft` with `warning` initials. See S3.
- :311 [P2] — `{driver.availabilityStatus}` renders the raw enum ("OnLoad",
  "OffDuty") into the meta line while more-screen.tsx:211 correctly humanises the
  same values. Fix: share `readableStatus`.
- :348-378 [P2] — the row's status button label is also the raw enum, and it is
  the only place in the app where a button's label is a state name rather than a
  verb. Fix: "Change".
- :518 [P2] — empty-state title uses `numeric`.
- :465 [P2] — `minHeight: 106` fixed on a row containing four text lines, with 5
  of 14 `<Text>` protected. Clipping risk at large type.

/(tabs)/more (src/screens/more-screen.tsx)
- :83 / :148 / :266 / :330 [P1] — the word "Workspace" appears four times on one
  screen: ScreenIdentityHeader title is "Account & app", then WorkspaceSwitcher's
  own "Workspace" heading, then a *different* section literally titled
  "Workspace" containing Inbox and PTI defects shortcuts, then an InfoRow labelled
  "Workspace" showing the org name. Fix: switcher = "Companies"; shortcut section
  = "Shortcuts"; InfoRow = "Company".
- :273-274 and :290-291 [P2] — shortcut icons in tinted rounded squares
  (`infoSoft` then `actionSoft` — two different tints for two sibling rows, and
  the first pairs an info fill with an action glyph). Icon-in-tinted-tile is a
  consumer-settings idiom; the app's own quiet chevron row (driver-earnings
  ActionRow) is better. Fix: chevron rows, no tiles.
- :456-457 [P2] — InfoRow repeats the same tinted-square idiom for three
  read-only facts (Product / Release / Workspace). Three icons decorating three
  strings. Fix: label-value rows, no icons.
- :86-147 [P2] — the profile "instrument" (Midnight card, 62pt ring avatar,
  ACTIVE SESSION overline, hairline rule, "Tenant-scoped session", a lock glyph
  and "Secured") is the heaviest object in the app and carries no action. Fix:
  name + email + role, flat, on the canvas; the Midnight instrument is reserved
  for the next decision.
- :131 / :143 [P2] — "Tenant-scoped session" and "Secured" are security theatre
  labels; they assert nothing the user can act on.
- :364-373 [P2] — two centred footer lines ("Haulspan · by Exadot" and "Haulspan
  is distributed by Exadot LLC") say the same thing twice.

/loads/[id] (src/screens/load-detail-screen.tsx)
- :178-180 [P2] — "ACTIVE LOAD" overline above the load number, while the native
  header at src/app/loads/[id].tsx:50 already shows the load number. The eyebrow
  restates the chrome.
- :202-211 [P1] — delay alert: `actionSoft` fill + `action` border + `warning`
  icon + `warning` text. Blue container, amber content.
- :109-110 [P1] — same collision on the "Load unavailable" mark.
- :251/:290/:306 [P2] — three uppercase overline section labels (MOVEMENT,
  HANDOFF NOTES, SETTLEMENT/FINANCIALS) while every other screen uses
  `SectionHeader`. Fix: SectionHeader.
- :401-424 — NOT A FINDING; `InspectionPanel`'s prominent/compact split is
  genuinely good — it collapses the instrument card when there is nothing to say.
- :451-490 — NOT A FINDING; MoneyRow's "status recolours the word, never the
  number" is the right money law. Propagate it, don't change it.

/loads/[id]/stop (src/screens/stop-workspace-screen.tsx)
- :401-407 [P1] — "Report problem" is a full-width primary-weight button that
  only prints "Call dispatch from the load screen to report a problem." Dead end.
- :370-399 [P1] — up to three stacked 52pt FieldActions at the decision point.
- :296-298 [P2] — raw ScrollView with `padding: mobileSpacing[4]` (16) instead of
  FieldScreen + screenGutter (18). Off-rhythm against Today, which it is pushed
  from.
- :299-308 [P2] — eyebrow + title + subtitle + badge, four-deep, above a progress
  strip that repeats the vehicle count already in the subtitle.
- :172-179 [P2] — loading state is a bare centred "Loading this stop…" string; the
  rest of the app uses ActivityIndicator (app-gate:28, load-detail:99). Third
  loading idiom.

/loads/[id]/stop/closeout (src/screens/stop-closeout-screen.tsx)
- :115-122 [P2] — same bare-text loading state.
- :204-206 [P2] — raw ScrollView, 16pt padding.
- :255-327 [P1] — up to four action controls (Try again, Report COD, complete
  stop, plus each blocker row) with no weight difference between the one that
  completes the stop and the ones that do not.
- :224-242 [P2] — `summaryLines` rendered as an undifferentiated stack of body
  lines inside a bordered block. The one thing the driver is asserting has no
  typographic priority over the notes about it.

/trips/[id] (src/screens/trip-overview-screen.tsx)
- :100 [P1] — "CURRENT TRIP" overline directly under a native header whose title
  is already the trip number (src/app/trips/[id].tsx:17). Redundant chrome.
- :155,184,187 [P1] — "Saving on this iPhone…", "saved on this iPhone".
- :148-188 [P2] — the Midnight `nowCard` contains Current row + divider + Next row
  + a primary button + a centred explanatory line. Five things; the button is
  visually below a divider that belongs to the rows. Fix: rows are navigation,
  the action moves out to a single screen-level primary.
- :182-188 [P2] — "Saved on this iPhone first, then sent automatically." is
  permanently visible even when nothing is queued — an always-on reassurance line.
  Fix: render only when `pendingCount > 0`.
- :205-232 [P2] — two more secondary FieldActions can appear directly under it.
- :249 / :284 [P2] — SectionHeader "Onboard & capacity" and "Rig & PTI" —
  ampersand-joined compound headings that name two things because the card
  underneath does two things.
- :0 [P2] — zero `maxFontSizeMultiplier` across 19 `<Text>`.

/trips/[id]/stops/[stopId] (src/screens/trip-stop-screen.tsx)
- :260 [P1] — "Arrival is saved on this iPhone with the location captured now."
- :190-192 [P2] — eyebrow "TRIP-123 · STOP 2" restates the header title.
- :212-242 [P2] — Call and Directions rendered as *solid Electric Blue* pills
  (:374-376 `restColor={palette.action}`), so two secondary utilities are the
  loudest action-coloured objects on a screen whose real primary ("Arrive at X")
  sits 60pt below in the same colour. Fix: Call/Directions become quiet
  `surfaceMuted` chips (the `StopAction` treatment already in
  operational-components.tsx:339-371).
- :316 / :328 [P2] — section titles "Deliver first" and "Then pick up" narrate an
  order rather than naming the content. Fix: "Deliveries" / "Pickups"; ordering is
  carried by position.
- :352 [P2] — "Departure is saved locally first and sends automatically." — a
  third phrasing of the same durability sentence ("on this iPhone" / "locally" /
  "on this device"). Fix: one string in one contract file.
- :0 [P2] — zero `maxFontSizeMultiplier` across 10 `<Text>`.

/finance/[loadId] (src/screens/load-finance-screen.tsx)
- :113-126 [P2] — no screen identity at all; the content starts with a card.
  Every ops screen leads with a title.
- :246-269 [P1] — "Record payment" — a money-writing action — is a `SignalCard`
  wrapped in a `Pressable`. A card pretending to be a button, while every other
  primary in the app is a `FieldAction`. Fix: FieldAction tone="primary".
- :167-170 [P2] — two StatusPills side by side (state + "COD"). Pill soup on the
  hero.
- :300-302 [P2] — 16pt gutter, 24pt section gap: off the 18/26 rhythm.
- :0 [P2] — zero `maxFontSizeMultiplier` across 12 `<Text>`.

/finance/[loadId]/cod (src/screens/cod-report-screen.tsx)
- :58,231,361 [P1] — hardcoded "iPhone".
- :481 [P2] — 16pt gutter.
- :0 [P2] — zero `maxFontSizeMultiplier` across 19 `<Text>`.
- :422 [P2] — 'Required for “Other”.' uses curly quotes where the rest of the app
  uses none; :419 'Describe what happened.' is an error string phrased as an
  instruction. Minor, but the validation voice is inconsistent within one form.

/finance/expenses (src/screens/expenses-screen.tsx)
- :424-441 [P1] — Approve and Reject are bare `<Pressable><Text>` with no style,
  no minHeight and no hitSlop. Real hit target ≈20pt against a 44pt floor, on a
  control that moves money. Fix: two `FieldAction`s (secondary + destructive) or
  chips at 44pt.
- :429 [P1] — Reject is drawn in `warningInk` (amber). Amber is rationed to
  "genuinely overdue / needs you"; a decision verb is not a state. Fix: Reject in
  `danger`, Approve neutral `ink` — colour on one, not both.
- :467-472 [P2] — a fourth hero-money type (30/900/-1).
- :481 [P2] — `rowTitle: 15/800 + textTransform capitalize` — the only
  capitalize-transform in the app, on a category name that is already cased.
- :283 [P2] — "Reviewed by the office before any money moves" as a section detail
  — a policy sentence in a heading slot.
- :0 [P2] — zero `maxFontSizeMultiplier` across 17 `<Text>`.

/settlements/latest (src/screens/settlement-detail-screen.tsx)
- :71-106 [P1] — the whole hero card turns `success` tone (green fill + green
  border) when status is Paid. Decorative success. Fix: flat hero; the
  `StatusPill` already states Paid.
- :159-199 [P2] — every trip is its own `SignalCard`, each containing a 4-line
  copy stack plus a 3-line money stack. Card-per-row for a ledger. Fix: flat rows
  with hairline separators; the reconciling line-set from driver-earnings is the
  right model.
- :180-183 [P2] — loads joined with `'  |  '` (double-space pipe) inside a meta
  line — a raw delimiter as layout.
- :3 of 30 [P1] — `maxFontSizeMultiplier` on 3 of 30 `<Text>`, on a screen whose
  content is entirely label/number pairs. Highest clipping risk in the app.
- :401 [P2] — 16pt gutter.

/conversation/[id] (src/screens/conversation-screen.tsx)
- :165-172 [P1] — own-message author label in `palette.action` (#2952F5) on an
  `ink` (#10151C) bubble ≈2.45:1. Fails text contrast in light mode.
- :211-218 [P2] — bubbles use `mobileRadius.card` (20). A chat bubble is a
  control-scale object; 20 on a 2-line bubble reads as an oval. Fix: `control`.
- :199 [P2] — 16pt gutter.
- :0 [P2] — zero `maxFontSizeMultiplier`.
- src/app/conversation/[id].tsx [P2] — no `HeaderFallbackBackButton`; a
  push-notification cold start into a thread has no way out. Same for
  loads/[id]/stop/index.tsx, loads/[id]/stop/closeout.tsx, pti/defects.tsx.

/pti/[type] (src/screens/pti-checklist-screen.tsx)
- :115 [P2] — "Which rig are you inspecting?" — a question as a screen title.
  Every other title in the app is a noun phrase.
- :250 [P2] — the section button label flips between "Section checked" and
  "Confirm section clear"; the first is a state, the second a command, on one
  control.
- :292/:303 [P2] — "Back: Brakes" / "Next: Lights" — two full-width nav buttons
  plus a third "Review & sign" at :316. Three slabs at the bottom of a form the
  driver walks section by section. Fix: a compact prev/next pair, one primary.
- :0 [P2] — zero `maxFontSizeMultiplier` across 9 `<Text>`.

/pti/[type]/success (src/screens/pti-success-screen.tsx)
- :71 [P1] — "Server confirmed. A real inspection protects you—take your time."
  The app scolding a driver for finishing quickly, with an unspaced em dash.
- :155-170 [P1] — three stacked full-width FieldActions.
- :122 [P1 Android] — `arrow.trianglehead.2.clockwise.rotate.90` is unmapped and
  is an iOS-18-era symbol; renders as `help_outline` on Android.
- :109-134 [P2] — the hero card's fill swaps between successSoft / dangerSoft /
  actionSoft while its 40pt glyph swaps success / danger / **warning** — the
  actionSoft (blue) branch pairs with an amber glyph. S3 again.
- :144-153 [P2] — a Defects/Streak stat pair on a terminal confirmation screen.
  Streak is a gamification metric on a DOT compliance record; pti-today-card.tsx:
  115-117 argues at length against exactly this, then this screen does it.

/pti/defects (src/screens/pti-defects-screen.tsx)
- :140-144 [P2] — an info FieldAlert ("Two-step safety release") rendered
  unconditionally on every visit, forever. A permanent explainer banner above the
  content is the definition of chrome that should be a one-time disclosure.
- :137 [P2] — eyebrow "PTI SAFETY" above title "Open defects" above a badge
  "N open" — three labels for one fact.
- :188 [P2] — "Record completed repair" is a `Text` in `palette.action` inside the
  card, i.e. blue text acting as a button with no button shape. The whole card is
  the pressable. Fix: chevron, or an explicit action row.
- :0 [P2] — zero `maxFontSizeMultiplier` across 7 `<Text>`.

/pti/history (src/screens/pti-history-screen.tsx)
- [P2] — same overline+title+badge triple in ScreenIdentityHeader; consistent with
  pti/defects, which is the one place that consistency exists. Low priority.

/inspection/[id] + /condition + /camera (inspection-screen.tsx,
condition-diagram-screen.tsx, guided-inspection-camera-screen.tsx)
- inspection-screen.styles.ts:23,49,77,81,162 [P2] — five ad-hoc type literals
  including `title: 28/900/-0.7` and `percent: 28/900` — a private type scale for
  the inspection flow, distinct from the 15 roles.
- inspection-components.tsx — 14 ad-hoc fontSize literals (9pt, 10pt, 11pt, 12pt
  at four weights). This is the least token-governed file in the tree.
- condition-diagram-screen.tsx:535-546 [P2] — 16pt gutter, 16pt gap.
- src/app/_layout.tsx:88-109 — NOT A FINDING; the reasoned refusal to seal the
  condition screen's back gesture is exactly the kind of decision that
  distinguishes designed software. Preserve the comment with the code.

/ (app-gate, sign-in)
- app-gate.tsx:72-104 [P1] — two banners can stack above the entire tab UI
  (wedged + offline), each 38pt, appearing and disappearing with no transition,
  shifting every screen below by up to 76pt. Fix: one banner slot, worst-state-
  wins, animated height.
- app-gate.tsx:77-79, :94-95 [P1] — `actionSoft` fill + `warning` glyph. S3.
- sign-in-screen.tsx:53-57 [P2] — `overline` used *below* the title as a
  subtitle.
- sign-in-screen.tsx:58-68 [P2] — two consecutive body paragraphs (tagline +
  instruction) plus a footnote plus a footer = five stacked text blocks on a
  screen with one button.
- sign-in-screen.tsx:61 [P2] — "Every vehicle, from pickup to payment." Product
  marketing on a login screen for an internal tool.
- sign-in-screen.tsx:132 [P2] — `title` overrides `display`'s letterSpacing from
  -0.8 to -1.3, forking the role.
- sign-in-screen.tsx:103 [P2] — "Secure storage · tenant-scoped access ·
  server-enforced role permissions" — three engineering claims as a trust badge.

/design-system (src/screens/design-system-gallery-screen.tsx)
- [P2] — a component gallery route registered in the production Stack
  (src/app/_layout.tsx:69). It gates on demo mode via `Redirect`, but the route
  and its 445 lines ship in the release bundle. Not a visual problem; flag for the
  eng lens.

Shared components
- src/components/app-header.tsx [P1] — dead file. Rendered nowhere. Carries three
  ad-hoc literals including a 28/800 title that competes with `display`.
- src/components/metric-grid.tsx [P1] — dead file. Carries a 25/800 value literal.
- src/components/load-card.tsx [P1] — dead file. Carries the third route rail.
- src/components/section-heading.tsx:19 [P2] — `18/800/-0.3`, 0.05 of tracking
  away from `sectionTitle`, with a comment admitting it. Delete, use SectionHeader.
- src/components/signal-card.tsx:38-58 [P2] — six tones on a card primitive, of
  which `default` is a plain surface and `primary` exists only because the
  `action` rename left a hole. Delete with S1.
- src/design/mobile-components.tsx:438-538 [P2] — nine ad-hoc literals in the file
  that publishes the type roles.
- src/design/mobile-components.tsx:415-436 `MoneyDisplay` [P2] — exported, used
  only in the design-system gallery. A public primitive nothing renders.

================================================================================
COPY FIXES
================================================================================
file:line — current → proposed

src/domain/roles.ts:48 — "Your operation at a glance" → (delete; no subtitle)
src/domain/roles.ts:50 — "Keep the whole operation moving" → (delete)
src/domain/roles.ts:52 — "Move today's board with confidence" → (delete)
src/domain/roles.ts:54 — "Turn completed work into collected cash" → (delete)
src/domain/roles.ts:56 — "Know the next stop before you roll" → (delete)
src/domain/roles.ts:58 — "A clear, current view of the business" → (delete)
  [all six: `greetingForRole` should be deleted and
   operations-today-screen.tsx:63 should drop `subtitle` entirely]
src/screens/today-screen.tsx:113 — "Morning, {name}" → "{Weekday}, {date}"
src/screens/operations-today-screen.tsx:64 — "Morning, {name}" → "{Weekday}, {date}"
src/screens/operations-today-screen.tsx:84 — "Current scope" → "Loads"
src/screens/operations-today-screen.tsx:83 — "Live load data" → "{n} in your scope"
src/screens/operations-today-screen.tsx:190 — "Open the underlying load record" → (delete)
src/screens/today-screen.tsx:216 — "Today's numbers" / "Other work numbers" → "Pay and COD"
src/screens/today-screen.tsx:162 — "Route clear" → "No active loads"
src/screens/today-screen.tsx:207 — "New assignments will appear here." → "No assignments."
src/screens/operations-queue-header.tsx:61 — "HAULSPAN COMMAND" → (delete row)
src/screens/operations-queue-header.tsx:72 — "FLEET ONLINE" → (delete badge)
src/screens/operations-queue-header.tsx:228 — "Checking historical archive across all 1,600+ loads…" → "Searching the archive…"
src/screens/operations-queue-header.tsx:233 — "Pull to refresh or choose another queue." → "Nothing in this queue."
src/screens/pti-success-screen.tsx:71 — "Server confirmed. A real inspection protects you—take your time." → "Server confirmed."
src/screens/pti-success-screen.tsx:76 — "Keep the app open for a moment. We will only mark this logged after the server confirms it." → "Sending. This is marked logged once the server confirms."
src/screens/pti-checklist-screen.tsx:115 — "Which rig are you inspecting?" → "Select rig"
src/screens/pti-checklist-screen.tsx:70 — "Reconnect to load today's checklist. Nothing has been lost." → "Reconnect to load today's checklist."
src/screens/trip-stop-screen.tsx:316 — "Deliver first" → "Deliveries"
src/screens/trip-stop-screen.tsx:328 — "Then pick up" → "Pickups"
src/screens/trip-stop-screen.tsx:260 — "Arrival is saved on this iPhone with the location captured now." → "Saved on this {device}. Location captured."
src/screens/trip-stop-screen.tsx:352 — "Departure is saved locally first and sends automatically." → "Saved on this {device}. Sends automatically."
src/screens/trip-overview-screen.tsx:187 — "Saved on this iPhone first, then sent automatically." → (render only when pending: "{n} saved on this {device}.")
src/screens/trip-overview-screen.tsx:155 — "Saving on this iPhone…" → "Saving…"
src/screens/trip-overview-screen.tsx:249 — "Onboard & capacity" → "Onboard"
src/screens/trip-overview-screen.tsx:284 — "Rig & PTI" → "Rig"
src/screens/team-screen.tsx:193 — "Live assignment capacity and exceptions" → "{n} drivers"
src/screens/team-screen.tsx:174 — "Assignment capacity and exceptions will appear here." → (delete; loading needs no body)
src/screens/team-screen.tsx:177 — "Add drivers from the administrative workspace before assigning loads." → "Add drivers in Haulspan Command."
src/screens/inbox-screen.tsx:122 — "Driver and dispatch coordination" → "{n} conversations"
src/screens/inbox-screen.tsx:112 — "Driver and dispatch messages stay attached to the correct workspace and load." → "Messages you send appear here."
src/screens/inbox-screen.tsx:188 — "Share the operational update…" → "Message…"
src/screens/inbox-screen.tsx:143 — "stored on this iPhone" → "stored on this {device}"
src/screens/office-money-screen.tsx:63 — "Receivables and payment state from the company ledger." → (delete)
src/screens/driver-earnings-screen.tsx:70 — "Finalized pay from the company settlement ledger." → (delete)
src/screens/driver-earnings-screen.tsx:107 — "Your latest statement will appear after payroll finalizes it." → "No statement yet."
src/screens/driver-earnings-screen.tsx:126 — "Submit fuel, tolls, and other claims for office review." → "Fuel, tolls, and other claims"
src/screens/office-money-screen.tsx:191 — "Nothing outstanding. Every billed load is paid." → "Nothing outstanding."
src/screens/office-money-screen.tsx:177 — "Review and decide driver-submitted claims." → "Driver claims awaiting a decision"
src/screens/office-money-screen.tsx:152 — "Work the oldest overdue receivable" → "Oldest overdue"
src/screens/expenses-screen.tsx:283 — "Reviewed by the office before any money moves" → (delete)
src/components/notification-settings-card.tsx:35 — "Enable timely load changes and messages. You stay in control." → "Load changes and dispatch messages."
src/components/notification-settings-card.tsx:34 — "Get dispatch alerts" → "Dispatch alerts"
src/components/sign-in-screen.tsx:61 (brand/identity.ts:18) — "Every vehicle, from pickup to payment." → (do not render on sign-in)
src/components/sign-in-screen.tsx:103 — "Secure storage · tenant-scoped access · server-enforced role permissions" → "Company account required"
src/components/app-gate.tsx:100 — "Offline workspace · saved work will sync after reconnection" → "Offline. Saved work syncs on reconnect."
src/components/app-gate.tsx:33 — "Opening your workspace" → "Loading"
src/components/app-gate.tsx:55 — "Check your connection and try again. If your session expired, sign in again." → "Check your connection, then try again."
src/screens/more-screen.tsx:131 — "Tenant-scoped session" → (delete)
src/screens/more-screen.tsx:143 — "Secured" → (delete)
src/screens/more-screen.tsx:156 — "Separate from employment status. Dispatch sees this state live." → "Dispatch sees this live."
src/screens/more-screen.tsx:237 — "Changes the scoped mobile experience." → "Changes the role this build shows."
src/screens/more-screen.tsx:266 — section "Workspace" → "Shortcuts"
src/screens/more-screen.tsx:330 — InfoRow label "Workspace" → "Company"
src/components/workspace-switcher.tsx:48 — "Choose the company you are working for." → (delete)
src/components/workspace-switcher.tsx:93 — "Unsynced inspections, commands, or messages must finish before switching." → "Finish syncing before switching."
src/screens/pti-defects-screen.tsx:141 — "Closing a defect records the repair. Out-of-service trucks and trailers stay blocked until Fleet explicitly returns them to service." → (move into the repair prompt; do not render as a standing banner)
src/screens/stop-workspace-screen.tsx:404 — "Call dispatch from the load screen to report a problem." → (delete the control; wire to the real report path)
src/screens/pti-today-card.tsx:102 — "Walk the checklist, note any defects, and sign." → "{n} checks"
src/screens/pti-today-card.tsx:51 — "Inspections complete" / "Pre-trip and post-trip are both done for today." → "Inspections done" / (delete body)
src/screens/pti-today-card.tsx:80 — "No active load or trip is assigned to you yet. Dispatch assigns your next load in Haulspan Command." → "No active load or trip assigned."
src/screens/today-screen.tsx:284 — "…· tap to refresh details" → (delete; the chevron says it)
src/screens/today-screen.tsx:119 — "Showing the last available route. Pull to refresh when signal returns." → "Showing the last synced route."
src/domain/roles.ts / everywhere — capitalisation: the app mixes "Trip" (capitalised
mid-sentence, ~14 sites in trip-overview/trip-stop) with "load"/"stop" lowercase.
Pick one: lowercase all three as common nouns.

================================================================================
THE 3-5 MOVES
================================================================================
Palette is owner-locked (Electric Blue / Ink / Canvas / Midnight instrument).
These work inside it.

1. ONE VOCABULARY. Delete signal-card / section-heading / status-pill /
   app-header / metric-grid / load-card. Migrate the six money screens onto
   FieldScreen + ScreenIdentityHeader + SectionHeader + StatusIndicator +
   FieldAction. Half this audit disappears with this one move.

2. MAKE MIDNIGHT THE SIGNATURE, NOT AN OCCASIONAL CARD. Exactly one Midnight
   instrument per screen, always the next decision, always at the top, always the
   only object carrying the lifted blue. Strip it from More's profile block and
   from empty states. A driver should be able to describe this app as "the one
   with the dark card that tells you what's next" — that is the memorable-thing
   anchor, and it is already built.

3. FLAT LEDGER, NOT CARDS. Below the instrument, everything is flat rows on the
   canvas with hairline separators and section headers — the grammar
   driver-earnings and WatchListRow already prove. No card-in-card, no
   icon-in-tinted-tile, no badge unless it is a genuine exception. One route rail.
   One status idiom (the dot). One list-row height (68).

4. RATION THE THREE SIGNALS BY LAW, IN CODE. Blue = the one thing to tap. Amber =
   this needs you now. Green = terminal-good only. Ship `containerFor(tone)` so a
   soft fill can never disagree with its ink, kill decorative amber/green on
   PICKUP/DELIVERY labels and on hero card fills, and extend the existing guard
   tests to fail the build on both. The token file already states this law; make
   it executable.

5. TYPOGRAPHY AS THE HIERARCHY. Resolve the migration aliases, delete the 56
   ad-hoc fontSize literals, and enforce that the largest thing on any screen is
   the one number or place-name the person came for — the stop, the payout, the
   count of cars owed. One `<AppText>` wrapper carrying per-role
   maxFontSizeMultiplier and tabular numerals for money. Nothing else grows.

================================================================================
NOT FINDINGS (already good — preserve)
================================================================================
1. src/design/foundation.ts as a document. The three-radius law, the fifteen
   roles, the no-lineHeight reasoning (:275-293), the shadow rationing
   (:372-376), the action-hue monopoly (:43-49) and the true dark re-derivation
   are all correct and well argued. Do not rewrite the tokens; make the screens
   obey them.
2. The screen/contract split. today-next-stop-contract.ts,
   stop-workspace-contract.ts, stop-closeout-model.ts, operations-today-contract.ts,
   driver-earnings-contract.ts, load-detail-contract.ts — every consequential
   decision is testable in node and the .tsx only draws. This is the reason a
   composition rebuild is safe to do at all.
3. The money-display law: "status recolours the word, never the number"
   (load-detail-screen.tsx:451-456) and the confirmed-vs-locally-accounted
   refusal to sum (capacity-contract.ts:75-90). Both are real product integrity
   decisions and both should propagate to the money screens, not be softened.
4. driver-earnings-screen.tsx:135-246 — the statement lead. Bare numeral hero, one
   muted meta line, status as a dot, a reconciling line-set that walks back to the
   hero. This is the composition the rest of the app should be measured against.
5. load-detail-screen.tsx:377-426 — `InspectionPanel`'s prominent/compact split:
   the instrument card collapses to a dot-and-word when there is nothing to say.
   That is the discipline this audit is asking for, already shipped once.
6. src/app/_layout.tsx:88-109 — the reasoned refusal to seal the condition
   screen's back gesture, and pti-today-card.tsx:115-117's refusal to gamify a DOT
   record. Judgement written into the code. Keep both, comments included.
