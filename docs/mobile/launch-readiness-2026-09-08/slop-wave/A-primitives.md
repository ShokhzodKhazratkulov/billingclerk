# Package A — shared design primitives (slop-fix wave, 2026-09-08)

Worktree `BillingClerk-wt/mobile-slop-0908`, branch `mobile/slop-fixes-0908` (from main
`5d9819ae`). Nothing committed, nothing staged, nothing pushed.

Scope was the shared primitives only: `design/mobile-components.tsx`,
`design/operational-components.tsx`, `design/load-row-contract.ts`,
`design/containers.ts`, `design/action-row.tsx`, `design/index.ts`,
`components/tab-stack.tsx`, `components/header-fallback-back-button.tsx`, plus the
guard tests beside them. No screen under `src/screens` was edited; `design/foundation.ts`
and `design/inspection/**` were not touched.

---

## Props a screen owner must now pass (route these)

| Prop | Primitive | Who must pass it | What happens today without it |
| --- | --- | --- | --- |
| `TimelineStop.completed`, `TimelineStop.exception` | `StopTimeline` (`design/operational-components.tsx`) | `src/screens/load-detail-contract.ts` builds the two stops (lines ~85–100) and already holds the state: `completed: Boolean(load.inspection?.pickupSignedAt)` / `…deliverySignedAt`, and `exception` from the load's delay reason or a live vehicle exception. `design-system-gallery-screen.tsx` should show one of each for the gallery. | Both props are optional and default to "unknown", so every rail dot renders **muted**. The screen compiles and reads honestly — it just never shows green or amber until the state is wired. |
| _(none)_ | `FieldScreen` | — | A1's inset is auto-detected from the navigator (see below); no screen has to pass anything. |
| _(none — value only)_ | `mobileLayout.bottomClearance` | tab-screen scroll containers | Already 124pt, which is **more** than the measured 83pt the floating capsule occludes. See A7. |

Screen-side follow-ups this package deliberately did **not** do (they are screen edits):
delete the six identity `badgeLabel` call sites (A11), pass the rail state (A5), give the
dark instrument/card surfaces their edge (A12), and make the tab bar opaque (A7).

---

## Items

### A1 — content scrolled under the status bar on every tab screen — FIXED
**Root cause.** `FieldScreen` added a top inset for Android only
(`Platform.OS === 'android' ? StatusBar.currentHeight : 0`) and trusted
`contentInsetAdjustmentBehavior="automatic"` for iOS. That behaviour keys off a native
navigation bar; a tab rendered `headerShown={false}` has none, so iOS inherited nothing —
`driver__today-scrolled__light.png` shows the clock sitting on the driver's one primary
button label, `owner__more-scrolled__light.png` the same on the role list.
`operations-screen.tsx` had already hit this (its own M-02 comment) and hand-rolled the
whole fix for its FlashList; the rule now lives in one place.

**Changed.** `design/containers.ts` gains the pure `screenTopInset({ platformOS,
safeAreaTop, androidStatusBarHeight, hasNativeHeader })` + `ANDROID_STATUS_BAR_FALLBACK`;
`FieldScreen` (`design/mobile-components.tsx`) uses it, pads on iOS too, and paints a
canvas-coloured scrim of exactly the inset height above the scroll content (padding alone
only moves the first row — scrolled content still passes under the clock). When we pad
ourselves the ScrollView switches to `contentInsetAdjustmentBehavior="never"` so the two
cannot stack. Exported from `design/index.ts` so the two FlashList tab roots can adopt it.

**Header detection is measured, not guessed and not a new prop.** Expo Router's native
stack publishes `HeaderHeightContext` with the real header height, or with the parent's
height (0) when a screen is `headerShown={false}`
(`node_modules/expo-router/build/react-navigation/native-stack/views/NativeStackView.native.js:228`).
A tab root reads 0 and pads; a pushed screen reads a real height and pads nothing. No call
site changes, and no pushed screen gets double-padded.

**Proving tests.** `design/containers.test.ts` — iOS/Android × header/no-header, the
Android fallback, and the negative/NaN floor. `design/screen-top-inset.guard.test.ts`
(new) — no screen outside a measured allowlist re-derives the inset, the allowlist entries
must still offend (so it can only shrink), and `FieldScreen` keeps *both* halves (the
`screenTopInset` call and the scrim). The allowlist is `operations-screen.tsx`,
`team-screen.tsx` (both FlashList tab roots — `team-screen.tsx:306` still carries the
Android-only half-fix, which is the screen sweep's to remove) and
`guided-inspection-camera-screen.tsx` (a full-bleed camera, and a frozen release source).
I had guessed `guided-inspection-camera-rail.tsx` too; the guard's first run proved it
takes insets as a prop, so it came back off the list.

**How it reads now.** Tab screens start below the clock and their content is masked by a
canvas strip as it scrolls; pushed screens are byte-identical to before.

### A2 — `SectionHeader` detail clipped mid-word at DEFAULT text size — FIXED
**Root cause.** `sectionMeta` had no `flexShrink` and no line cap, so a secondary label
sharing a `space-between` row with the title was laid out at its intrinsic width and ran
off the screen edge: "Check each exception, or confirm this wh"
(`driver__pti-start__light.png`), "Changes the role this build sh"
(`owner__more__light.png`, and again at XXXL).

**Changed.** `flexShrink: 1` on the detail (and on the title), `numberOfLines={2}`, and the
detail now stacks under the title — reusing the existing `sectionHeaderAccessibility`
variant — whenever `accessibilityLayout` is on **or** the detail is longer than
`SECTION_DETAIL_ROW_BUDGET` (28 chars), which no phone can hold beside a section title.
`sectionMeta` also stopped forking the type scale (12/700 → `mobileTypography.label`,
tabular numerals kept).

**Proving test.** `design/row-text-shrink.guard.test.ts` (new) asserts every row-layout
secondary Text in the design system declares `flexShrink: 1`
(`sectionMeta`, `statusText`, `identitySubtitle`, `action-row#detail`,
`operational-components#meta`) — property, not instances (C-62).

**How it reads now.** "4 of 5" and "3 remaining" still sit on the title's right; a
sentence drops to its own full-width line under the title instead of being cut in half.

### A3 — `StatusIndicator` shouted in an ad-hoc uppercase role — FIXED
**Root cause.** `statusText` was a private micro-role — `fontSize: 10, fontWeight: '800',
textTransform: 'uppercase', letterSpacing: 0.5` — producing the AT RISK / IN TRANSIT /
PENDING / DELIVERED stack on `accountant__today__light.png`. `foundation.ts` gives
`overline` the only licence to uppercase, and spec §4 allows one overline per screen (the
eyebrow).

**Changed.** `statusText` → `mobileTypography.meta` (+ `flexShrink: 1`), sentence case,
the dot keeps the signal. Every call site already passes sentence-case labels ("At risk",
"Demo mode", "Delivered"), so nothing else moved. `MoneyDisplay`'s `moneyLabel` carried
the identical fork and became `mobileTypography.micro` for the same reason.

**Proving test.** `design/row-text-shrink.guard.test.ts` — no design primitive declares
its own `textTransform: 'uppercase'`, with one measured carve-out
(`design/inspection/inspection-components.tsx`, owned by the inspection sweep) that must be
pruned once it stops offending.

**How it reads now.** "At risk" · "In transit" · "Delivered" as meta text with a coloured
dot; the screen's eyebrow is the only uppercase on it.

### A4 — the load row lost the deciding fact, and money did not align — FIXED
**Root cause.** `LoadVehicleRow` clamped the title at one line unconditionally and stacked
the exception word **over** the amount in the trailing column, so the widest thing in the
row was a delay sentence: "Auction release pending" pushed BC-10476's title to
"BC-10476 · Baltimore, M…" (`owner__dispatch-all-filter__light.png`), and the amount it
displaced ($1,150 / $748) sat a line below its neighbours (`driver__work__light.png`).

**Changed.**
- Row: title `numberOfLines={2}`; the amount is **alone** in the trailing slot; the row is
  top-aligned so the amount sits on the title's baseline; the exception word moved to the
  meta line as its amber prefix ("COD due · Pending · 2023 Porsche Taycan…", spec §2).
- Contract (`design/load-row-contract.ts`): the drawn word is capped at
  `EXCEPTION_WORD_BUDGET` (2) by `shortExceptionWord` via the reviewed
  `EXCEPTION_SHORT_FORMS` table ("auction release pending" → "Auction hold", plus ten
  other reasons), falling back to the app's existing `GENERIC_EXCEPTION_WORD` ("At risk",
  already used by `load-detail-contract.ts`) when a reason is long and unknown.
- C-31 kept honest: the office's **verbatim** words survive on the model as
  `exceptionDetail`, and that is what the row announces to a screen reader. Nothing is
  machine-clipped into a claim nobody made. The module comment was rewritten to state
  both rules rather than the old one it now only half-obeys.
- Amber stays on the exception word only, amounts stay ink, "At risk first" ordering is
  untouched (it lives in the screens' own contracts).

**Proving tests.** `design/load-row-contract.test.ts` — the mapped short form + preserved
detail, COD, no-exception, case/whitespace-insensitive lookup, the generic fallback, and
two invariants over the table itself (every value ≤ 2 words, every key lower-cased).

**How it reads now.** "BC-10476 · Baltimore, MD → Charlotte, NC" keeps both cities;
"Auction hold · Pending · 2025 Ford F-150 · Nina Alvarez" is the meta line; $800 sits on
the title baseline in the same column as $900 and $1,150.

### A5 — route-rail dots coloured by stop TYPE, not state — FIXED
**Root cause.** `operational-components.tsx` had
`const dotColor = pickup ? palette.warning : palette.success;` — a signed pickup was amber
("needs you now") and an untouched delivery green ("terminal good") on every load detail
(`owner__load-detail__light.png`, `owner__decision-review__light.png`), which is exactly
what spec §4 rations those hues against.

**Changed.** New pure `stopDotTone(state)` in `load-row-contract.ts`: amber only for a
real exception, green only for a completed stop, `palette.muted` otherwise, with an
exception outranking completion. `TimelineStop` gains optional `completed` / `exception`;
absent state renders muted, so the screen compiles and stays honest before its owner wires
it. The contrast comment above the old line — which measured amber/green legibility but
never asked whether a signed pickup should be amber at all — was removed and replaced with
the state rule; `contrast-gate.test.ts` still asserts those tokens' legibility.

**Proving test.** `design/load-row-contract.test.ts` → `stopDotTone` (muted default,
green only when completed, amber only on exception, exception outranks completion).

**How it reads now.** Two quiet dots on an ordinary load; green appears when a stop is
actually done and amber only when something needs the driver.

### A6 — filter chips at `pill` radius — NOT REPRODUCIBLE; PINNED INSTEAD
**Measurement.** The chips are already `mobileRadius.control`:
`screens/operations-queue-header.tsx#filter` and `design/form-components.tsx#chip` both
say `borderRadius: mobileRadius.control`. I measured the selected "All" chip in
`owner__dispatch-all-filter__light.png` rather than trusting the source: the fill is
131 × 100 px (≈ 44 × 33 pt at 3×) with flat top/bottom/side edges and a ~14pt continuous
corner — a `pill` chip of that height would be a 16.5pt semicircle with no straight
vertical edge at all. The "pill" reading comes from a 14pt radius on a short chip, not
from the wrong token.

**Changed.** Nothing in the components. `design/radius-guard.test.ts` gains a pin so both
chip styles must stay `control` and can never drift to `pill`. The selected chip's solid
Ink fill was correct and is untouched.

### A7 — translucent floating tab capsule — NOT MINE; ROUTED (with measurements)
**Root cause (measured).** The capsule is the **native** iOS 26 liquid-glass tab bar from
`NativeTabs` in `src/app/(tabs)/_layout.tsx`, not anything in `src/components/tab-stack.tsx`
(that file is the per-tab `Stack` wrapper — it draws no tab bar, so there was nothing for
me to change in it). On `driver__today__light.png` the capsule fill measures RGB
(251, 252, 253) over a (246, 247, 248) canvas — i.e. `surface` white rendered through the
system glass, which is why "Confirm pickup inspection · Manheim, PA" reads through it.

**Geometry, measured on the same screenshot (iPhone 16 Pro, 402 × 874 pt):** capsule
62pt tall × 360pt wide, 21pt side gutters, bottom edge 21.3pt above the screen bottom, so
the band from the capsule's top to the screen bottom is **83pt**.
`mobileLayout.bottomClearance` is **124pt** — already 41pt more than the occlusion, so no
tab screen needs more bottom padding, and screens that use the token are correct as they
stand. Rows are bisected because the bar is see-through and inset from the edges, not
because content runs out of room.

**The fix, for whoever owns `src/app/(tabs)/_layout.tsx`:** `NativeTabs` accepts iOS-only
`disableTransparentOnScrollEdge?: boolean` and `blurEffect?: NativeTabsBlurEffect`
(`node_modules/expo-router/build/native-tabs/types.d.ts`). Either make the bar opaque at
the scroll edge or give it a real system blur (`systemChromeMaterial`) — the current state
is neither. I did not edit that file: it is outside this package's file set.

### A8 — `ActionRow` swallowed the middle of a three-line instruction — FIXED
**Root cause.** `detail` was clamped at `numberOfLines={2}`, so at XXXL
"Check each exception, [or confirm this whole] section is clear."
(`driver__pti-checklist__light__xxxl.png`) lost its middle.

**Changed.** `DETAIL_MINIMUM_LINES = 3`, raised to 4 at
`fontScale >= DETAIL_LINE_GROWTH_SCALE` (1.2); `flexShrink: 1` + `minWidth: 0` on the copy
column so the row gives width before it gives words.

**Proving test.** `design/row-text-shrink.guard.test.ts` — `ActionRow` carries no literal
`numberOfLines={1|2}` anywhere and keeps a floor constant of 3.

### A9 — the back button's clipped square shadow — ROOT CAUSE CORRECTED; component fixed anyway
**Measurement first.** The gray rectangle right of the chevron on
`driver__stop-screen__light.png` is **not** `HeaderFallbackBackButton`: that component
draws no disc and no shadow, tints its chevron `palette.action` (blue) and always renders a
destination word. The screenshot shows a black chevron inside a white circular glass disc
with a radial shadow clipped by the header's bottom edge, and no label — that is **iOS 26's
own native back button**, which is what renders whenever `canGoBack` is true (as it was on
both cited screens; the fallback only mounts when there is no back stack). Fixing it means
changing the native header presentation in `src/app/loads/[id].tsx` /
`src/app/loads/[id]/stop/*` — screen-shell files outside this package.

**Changed anyway (spec §1 compliance).** `HeaderFallbackBackButton` is now a bare
`ink`-tinted chevron with no visible label and a 44 × 44 target — visually identical to the
native chevron beside it, so the fallback no longer announces itself as a different
control. The destination still follows the ROLE and the **accessibility** label still names
it ("Back to Loads"), which was the point of the original fix. With the 17pt label literal
gone, the file left `typography-guard.test.ts`'s `LEGACY_EXEMPT` and joined
`MUST_BE_ENFORCED` — the ratchet tightened by one file.

### A10 — `EmptyState` — NOT MINE
Not created, not exported. `src/design/empty-state.tsx` (package B1's, untracked in the
shared checkout) is imported directly by its own screens; `design/index.ts` carries no
reference to it.

### A11 — the identity header's trailing badge was a filled pill — FIXED
**Root cause.** The trailing slot drew a `surface`-filled, hairline-bordered pill, which
reads as a tappable chip and gave a role word the weight of a control
(`owner__more__light.png`: a white "Owner" pill). Spec §1 says this slot is a
StatusIndicator dot + word.

**Changed.** The badge now renders `<StatusIndicator label={badgeLabel} tone={…} />` — no
fill, no border, no radius; the wrapper keeps only the 44pt minimum height so the header
row's rhythm is unchanged. `badgeTone` maps `success → success`, `neutral → neutral`,
`action → info` (the indicator's blue family). `badgeAccessibilityLabel` now actually wins:
the wrapper sets `accessible` only when an override is passed, because a non-`accessible`
View drops its own label on iOS and the caller's "Current role Owner" was being silently
replaced by "Status Owner". The comment forbidding identity badges in this slot is kept.

**How it reads now.** A dot and a word at status weight — so the three legitimate uses
(availability, "Done", "Action needed") read as status, and the six identity badges the
screen owners are deleting look as out of place as they are.

### A12 — dark-mode instrument nearly invisible on carbon — SKIPPED (not my files)
The surfaces live in screens, so per the item's own instruction I stopped and report them:

- driver Today instrument: `src/screens/trip-today-instrument.tsx` (it already uses
  `palette.instrumentLine` for its inner stop band — the same token is what the outer
  chassis needs in dark);
- office Today instrument: `src/screens/operations-today-screen.tsx` (`styles.instrument`,
  `restColor={overview.instrument}`);
- the flat cards on `driver__more__dark.png`: `src/screens/more-screen.tsx`
  (`styles.infoList` / `styles.roleList`, `backgroundColor: more.surface`).

A 1px `palette.instrumentLine` edge applied in the **dark scheme only** belongs in those
three files.

---

## Gates (run from `apps/mobile`, exit code written into each log and grepped)

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit` | EXIT=2 — **all** errors are in sibling-owned, mid-edit files: `screens/stop-workspace-contract.test.ts`, `screens/today-next-stop-contract.test.ts`, `screens/operations-today-contract.test.ts`, `screens/operations-today-screen.tsx`, `inspection/inspection-review-contract.test.ts`. Zero errors under `src/design` or `src/components`. |
| Lint | `npx eslint .` | EXIT=1 — one error, `screens/operations-screen.tsx:81` `react-hooks/set-state-in-effect` (a sibling's new `useEffect`). `npx eslint src/design src/components` → EXIT=0. |
| Tests | `npx vitest run` | EXIT=1 — 3016 passed / 16 failed, every failure in a sibling's file (`screens/operations-today-contract.test.ts`, `screens/settlement-detail-contract.test.ts`, `providers/sync-invalidation.test.ts`, `inspection/session-capture.test.ts`). `npx vitest run src/design src/components src/domain src/navigation` → EXIT=0, 1043 passed. Design + components alone: 852 passed. |
| LOC | `node scripts/check-loc.mjs` | EXIT=1 — `screens/stop-workspace-contract.test.ts` at 691 lines (sibling's file). My largest file, `design/mobile-components.tsx`, is at **598** lines against the 600 ceiling — it passes, but it is now one edit from failing. See the note below. |
| Brand tokens | `node scripts/sync-brand-tokens.mjs --check` | EXIT=0 |

Nothing red is attributable to this package; the coordinator's full-tree gate after the
wave merges is the one that matters.

**LOC warning to carry forward:** `design/mobile-components.tsx` ended this package at 598
of 600 lines (it was 551). It is green today, but the NEXT change to it must split first
(the obvious seam: lift `FieldScreen` + `screenTopInset` wiring, or `MoneyDisplay` +
`StatusIndicator`, into their own module) rather than push the ceiling.

## Files touched

```
apps/mobile/src/design/containers.ts
apps/mobile/src/design/containers.test.ts
apps/mobile/src/design/mobile-components.tsx
apps/mobile/src/design/operational-components.tsx
apps/mobile/src/design/load-row-contract.ts
apps/mobile/src/design/load-row-contract.test.ts
apps/mobile/src/design/action-row.tsx
apps/mobile/src/design/index.ts
apps/mobile/src/design/radius-guard.test.ts
apps/mobile/src/design/typography-guard.test.ts
apps/mobile/src/design/screen-top-inset.guard.test.ts      (new)
apps/mobile/src/design/row-text-shrink.guard.test.ts       (new)
apps/mobile/src/components/header-fallback-back-button.tsx
docs/mobile/launch-readiness-2026-09-08/slop-wave/A-primitives.md  (new, this file)
```

`apps/mobile/src/components/tab-stack.tsx` was in the package's file set but needed no
change — see A7.

## Uncertainty for Codex

1. **A1 rests on `HeaderHeightContext`.** The provider is real
   (`NativeStackView.native.js:228`) and the semantics are read from source, but the
   inset itself has not been observed on a simulator in this wave. If a pushed screen ever
   renders outside a native stack, it would read `undefined` and pad by the safe area.
   Worth one simulator pass over a tab root and a pushed screen.
2. **A4 changes what the amber word SAYS** for long delay reasons ("Auction release
   pending" now draws as "Auction hold"). The full text is preserved in
   `exceptionDetail` and announced to VoiceOver, but this is a copy decision the owner may
   want to confirm — especially the `EXCEPTION_SHORT_FORMS` entries beyond the auction
   case, which I authored from plausible dispatch vocabulary rather than from observed
   production `delayReason` values (the demo fixtures contain exactly one).
3. **A5 ships dark until a screen wires it.** Until `load-detail-contract.ts` passes
   `completed` / `exception`, every rail dot is muted — strictly better than the wrong
   colour, but it is a visible change from today's amber/green.
4. **A9's real defect is unfixed.** The shadow bleed is the native iOS 26 back button;
   only the fallback component was in scope.
5. **A2's 28-character budget** is a judgement call, not a measurement — it separates
   "4 of 5" / "3 remaining" from the two sentences that clipped, but a screen with a
   ~30-character detail will now stack where it previously fit.
