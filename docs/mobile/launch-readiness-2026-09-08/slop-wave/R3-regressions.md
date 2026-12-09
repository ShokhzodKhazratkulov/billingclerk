# R3 — the three "regressions" from the r2 re-shoot, and one demo defect

Measured on the booted iPhone 17 Simulator (`89E08602-CADA-4260-B454-580AA9B48048`)
against branch `mobile/slop-fixes-0908`, Metro in demo mode from
`/Users/usaid/Developer/BillingClerk-wt/mobile-slop-0908`. Frames below are
Simulator points from `idb ui describe-all`; the screen is 402 x 874.

## R3-0 — the confound that has to be stated first: the r2 re-shoot ran at XXXL

The first measurement of the session, before touching anything:

```
$ xcrun simctl ui booted content_size
extra-extra-extra-large
```

The r2 smoke set `extra-extra-extra-large` for its accessibility pass and never
reset it, so every capture after that point — including the ones named
`…__light.png` with no `__xxxl` suffix — was taken at XXXL Dynamic Type.
Measured proof that the app renders a third larger there (same Today screen,
same build, `idb ui describe-all` heights):

| element (token) | `large` | `extra-extra-extra-large` |
| --- | --- | --- |
| "Tuesday, September 8" (`label`, 13) | h=16 | h=21 |
| "Today" (`display`) | h=36 | h=49 |
| "Loads" (`sectionTitle`) | h=22 | h=29 |
| a Today load row | h=99 | h=124 |

So `fontScale` at XXXL measures ~1.31–1.35. That number is the key to R3-2: it is
BELOW every stacking threshold in the app (`fontScale >= 1.4` in
`condition-diagram-screen.tsx`, `fontScale >= 1.6` for `accessibilityLayout`
everywhere else), while the text is 35 % larger. XXXL is a **dead band** — the
largest non-accessibility size a normal user can pick from Settings, and the one
size for which no screen adopts its large-text layout.

A second r2 artifact, same class: the Simulator's photo library had been loaded
(`xcrun simctl addmedia`) with the smoke's own `tmp-*.png` app screenshots. See
R3-1.

## R3-1 — review step renders "oversized tiles with no thumbnails, interleaved with unrelated content"

**Verdict: not a defect. Test data.** No code changed.

The r2 report reads the review grid as a broken layout showing other mounted
screens through it — PTI Pass/Fail rows with red validation errors, a "Legal
handoff / Consignee full name" field, a floating "Complete delivery" button.

Measured cause: the Simulator's photo library had been loaded with the smoke's
OWN screenshots. `driver__inspection-photos-done__light.png` and
`tmp-photo-library-open.png` from r2 show the picker itself — every cell in it
is a picture of this app. The smoke then chose eight of those as the vehicle's
eight required photos, and the review grid rendered them faithfully. The "PTI
rows with red validation errors" is a photograph of a PTI screen; the "Legal
handoff" field is a photograph of the closeout; the "Complete delivery" button
is a photograph of the stop screen. Every fragment is inside a tile's 96pt
thumbnail box, never outside one.

Reproduced deliberately: eight solid-colour images were generated
(`scratchpad/smoke-0908-r3/media/photo*.png`), `xcrun simctl addmedia`-ed, and
seven of them plus one leftover app screenshot were captured as the eight
required views.

- `smoke-0908-r3/R3-1-review-xxxl-top.png` — eight tiles, eight thumbnails,
  the seven colour swatches in their own tiles and the ONE remaining app
  screenshot in the VIN tile. Nothing foreign, nothing transparent.
- `smoke-0908-r3/R3-1-review-xxxl-dark.png` — the same screen in dark mode.
  This settles the "some fragments keep a light background" half of the report
  as well: the only light rectangle on the screen is the VIN tile's photo,
  because the photo is a light screenshot. Every piece of app chrome is dark.

The frames confirm the layout is exactly what the stylesheet says
(`inspection-screen.styles.ts`: `photoTile` 48 %, `photoThumb` 96, `photoMeta`
padding 9): tile pitch measured 165pt = 96 + 9 + 21 + 4 + 18 + 9 + 8 gap. No
container lost `flex: 1`, no `Image` source is broken, `numColumns` is not
involved (it is a wrapping `View`, not a `FlatList`).

The tiles do look large in the r2 shots because that run was at XXXL (R3-0) —
the labels are `label`/`micro` scaled ~1.35x, not oversized styles.

**Process note for the next re-shoot:** the smoke that populates the photo
library should add recognisable NON-app images, and must reset
`xcrun simctl ui booted content_size large` after its accessibility pass. Both
of this round's HIGH findings are artifacts of not doing so.

## R3-2 — "Done" renders past the right edge on the condition sheet

**Verdict: real, production-visible, FIXED.** Commit `ecd4adf4`.

Reproduced first, at XXXL, on unmodified HEAD:

```
'No damage found'   Button  x=186  y=810  w=201
'Done'              Button  x=399  y=810  w=85     <- 399+85 = 484 on a 402pt screen
'0 condition marks' Static  x=16   y=824  w=158
```

Then measured across every Settings text size, which is what turned a
one-size bug into the root cause:

| content size | `Done` frame (pre-fix) | right edge | on screen? |
| --- | --- | --- | --- |
| `large` (default) | x=313 w=73 | 386 | yes, exactly |
| `extra-large` | x=349 w=77 | **426** | no — 24pt past |
| `extra-extra-large` | (stacked) | — | — |
| `extra-extra-extra-large` | x=399 w=85 | **484** | no — 82pt past |

Cause: `condition-diagram-screen.tsx` stacked its footer at
`const stacked = fontScale >= 1.4`. 1.4 is a scale iOS does not reach before
the ACCESSIBILITY sizes — L 1.0, XL ~1.12, XXL ~1.24, XXXL ~1.35 — so the
threshold fired for nobody who had not turned on the accessibility text sizes,
while the row it guarded only ever fitted at the default size. `FieldAction`
did NOT regress (`git diff 5d9819ae HEAD -- src/design/mobile-components.tsx`
does not touch it), and the wave's five-line change to this screen was to an
unrelated section title. The bug is older than the wave; XXXL is simply what
the r2 shoot happened to be left in.

Fix (root, not per-screen patch): `LARGE_TEXT_STACK_SCALE` in
`src/design/foundation.ts`, carrying the measurement table above, exported
from `src/design/index.ts`, read by the screen. The property it encodes is
"this row fits at the default text size and at no other", not "1.35 broke".

Two alternatives were implemented, measured on the Simulator, and REMOVED
because they changed the correct default render:

- `flexWrap: 'wrap'` on the bar — with wrap, Yoga lays each child out at its
  intrinsic width and breaks lines, so at the DEFAULT size `Done` dropped onto
  a second row. It also silently broke the stacked variant: a column container
  with wrap on sizes its flex line to the widest child, so `alignItems:
  'stretch'` produced three 201pt controls instead of three 370pt ones.
- `flexShrink: 1` + `numberOfLines={2}` on the status Text — took six more
  points off it and split "0 condition marks" into two lines at the default
  size.

Both absences are pinned by the guard with the reason, so neither comes back
as an obvious improvement.

Proof, after the fix:

| size | measured frames |
| --- | --- |
| `large` | row: status w=123, "No damage found" x=151 w=162, `Done` x=324 w=73 |
| `extra-large` | stacked: three rows, each x=16 w=370 |
| `extra-extra-extra-large` | stacked: three rows, each x=16 w=370 |

Screenshots: `smoke-0908-r3/R3-2-after-default.png`,
`R3-2-after-xl.png`, `R3-2-after-xxxl.png`.

Test: `src/screens/condition-diagram-screen.guard.test.ts`, two new cases —
the threshold is read from the shared token and lies in (1.0, 1.11], and the
bar carries neither `flexWrap` nor `flexShrink`. Both were verified to go RED
against the pre-fix source (`fontScale >= 1.4` restored): 2 failed / 13 passed.

**Residual, NOT introduced here and not fixed:** at the default size the
painted `Done` pill now ends at x=397.3 where the pre-wave build
(`smoke-0908/driver__condition-marker__light.png`) ended it at x=385.7 — the
row is ~11pt wider than it was and has eaten most of the bar's 16pt right
padding. Still fully on screen, and identical with and without this commit
(at `fontScale` 1.0 the changed branch is not taken), so it is a wave-era
width drift somewhere in `FieldAction`/typography rather than part of R3-2.
Recorded here so it is not rediscovered as new.

## R3-3 — "the tab capsule's tap opens the load row under it"

**Verdict: not reproducible on HEAD. No code changed, nothing bisected —
there was no failing observation to bisect against.**

The tab bar's frame is the same scrolled and at scroll top, at both text
sizes: `'Tab Bar' Group x=0 y=791 w=402 h=83`, measured on Owner Today at
scroll-top, mid-scroll, at scroll-bottom, at `large` and at
`extra-extra-extra-large`. It does not move, grow or shrink with scroll
offset, so `disableTransparentOnScrollEdge` (`b1600b7d`) has no frame to
change and there is nothing for the `FieldScreen` scrim (`2822190c`) to
overlap — the scrim is `position: 'absolute'; top: 0` with
`pointerEvents="none"`, 800pt away from the capsule.

The reported tap was then driven eight times, in every configuration the
report names and several it does not. In all of them the capsule won:

| configuration | tap | result |
| --- | --- | --- |
| Owner Today, scroll top, `large`, row `BC-10455` at y=760-859 under the point | (121,832) | Dispatch |
| Owner Today, mid-scroll, `large`, `All loads` at y=821-881 under the point | (121,832) | Dispatch |
| Owner Today, mid-scroll, `large`, zero-duration tap | (121,832) | Dispatch |
| Owner Today, scroll top, XXXL, row `BC-10491` at y=758-882 under the point | (121,832) | Dispatch |
| Owner Today, mid-scroll, XXXL, row `BC-10455` at y=764-888 under the point | (121,832) | Dispatch |
| Owner Today, XXXL, tap fired DURING scroll deceleration | (121,832) | Dispatch |
| More role list, XXXL, `Driver` button at y=800-870 under the point | (121,832) | Dispatch |
| Owner Today, `large`, tap 12pt BELOW the painted capsule, on the visible `All loads` row | (121,865) | `All loads` |

The last row is the useful one, because it is the only place the geometry is
actually interesting. The painted capsule ends at y=853 (measured off
`01-relaunch-large.png` by scanning column x=201 for the canvas colour
returning), while the tab bar's touch group runs to y=874 — 21pt of touch area
under a pill that is not drawn there. A tap in that strip lands on the
CONTENT, not the tab: `(121,865)` opened `All loads` (the Dispatch screen
showing "5 loads"), not the Dispatch tab (which shows "3 loads"). So the
hit-testing is correct in both directions and the strip is not a trap either.

I cannot fix what I cannot make fail, and applying "the smallest real fix"
to a hit-test I measured as correct would be guessing. Recorded as
not-reproduced with the A/B above; if the owner or a re-shoot hits it again,
the discriminator to capture is the Dispatch header count — **"3 loads" means
the tab fired, "5 loads" means the `All loads` row fired** — plus the
`idb ui describe-all` frame list at the instant of the tap.

## R3-4 — a gated demo delivery ends with "A vehicle on this load still needs its inspection"

**Verdict: real (demo mode only), FIXED.** Commit below.

Reproduced on the Simulator by walking the whole delivery — arrive, 8/8 photos,
report no damage, consignee name + signature, Finish delivery, skip feedback,
Complete delivery, Complete delivery again on the closeout — and landing on
Today with the amber refusal and the route queue reverted to "1. Complete
delivery inspection". It does not self-heal: still refusing 25 s later, and
"Retry evidence sync" answered "The server refused 1 command."

### The measurement

The report's hypothesis was a RUNTIME ORDER problem — `complete` running
before the queued `sign-inspection` had drained. A `console.warn` trace
through `executeCommand`/`runInspectionSync` (temporary, removed) shows the
order was never wrong:

```
[R34] exec mint-token       ... ok
[R34] exec upload-evidence  ... ok      (x8)
[R34] exec save-fields      ... ok
[R34] exec sign-inspection  ... ok
[R34] exec confirm-workflow ... FAIL ApiRequestError:
        1 vehicle still needs evidence before this load can advance.
        reason=inspection_missing
```

`sign-inspection` ran FIRST and succeeded. What never appeared in the trace is
the line instrumenting `withDemoSignatureOverride` — **the demo signature
recorder was never entered at all.**

### The cause

`InspectionSyncOptions.onDemoSigned` was OPTIONAL, and `syncInspectionSession`
has two call sites:

- `src/providers/offline-sync-provider.tsx` (the background drain) — passes
  `onDemoSigned: recordDemoSignature`.
- `src/screens/inspection-screen.tsx` `syncCurrent` (the FOREGROUND send, the
  one "Finish delivery" and "Retry evidence sync" actually run) — **did not
  pass it.**

Both type-checked, because the option was optional and the demo branch called
it as `options.onDemoSigned?.(...)`. So on the path a driver actually takes,
`sign-inspection` completed, wrote nothing into the demo fixture, and the
`confirm-workflow` queued immediately behind it was refused
`inspection_missing` by the demo engine — correctly, given what it could see.
The command went `needs_attention`, the load never left
`DeliveryArrived`, and "Complete delivery" could be tapped forever.

This is why package C's node test passed while the app failed: that test drives
the three calls the BACKGROUND drain makes, and the background drain was the
call site that was already correct. Nothing exercised the screen's own send.

### The fix

`onDemoSigned` is now REQUIRED, and the demo branch calls it unconditionally,
so `tsc` refuses a call site that forgets it — which it immediately did,
naming both test fixtures and nothing else in production but the screen.
`inspection-screen.tsx` takes `recordDemoSignature` from `useApp()` and passes
it. Demo path only: in real mode the callback is never invoked.

### Proof

| | before | after |
| --- | --- | --- |
| Finish delivery | "Evidence not sent yet · Retry evidence sync" | goes straight to Stop feedback |
| stop screen | vehicle "Not sent", "0 of 1 confirmed by the office" | vehicle "Confirmed", "1 of 1 confirmed by the office" |
| Today after Complete delivery | amber "A vehicle on this load still needs its inspection", queue "1. Complete delivery inspection" | no refusal, primary "Complete load", queue "1. Complete load · Raleigh, NC" |

- `smoke-0908-r3/R3-4-before-fix-today-refused.png`
- `smoke-0908-r3/R3-4-after-fix-today.png`
- `smoke-0908-r3/R3-4-after-fix-closeout.png`

Tests: `tsc` is the primary guard (the option is required).
`src/inspection/demo-signature-callsites.guard.test.ts` guards the guard — the
`?` cannot come back, the call cannot go optional again, both call sites must
pass it, and the screen must pass the provider's recorder rather than a local
stub. Verified RED against the pre-fix screen (2 failed / 2 passed).

### Defect class

New instance of the "optional dependency that is mandatory for one mode"
shape: a callback that is `?:` in the type is invisible to every gate, so the
one call site that forgets it fails only at runtime, only in that mode, and
only after a fifteen-step journey. Standing prevention: when a callback is
required for the correctness of ANY mode, type it required and let `tsc` be
the census of call sites — an optional hook is a guard nobody runs.

## Gates

Run from `apps/mobile` on the final tree.

| gate | result |
| --- | --- |
| `npx tsc --noEmit` | EXIT=0 |
| `npx eslint .` | EXIT=0 |
| `npx vitest run` | EXIT=0 — 177 files, 3136 tests passed |
| `node scripts/check-loc.mjs` | EXIT=0 |
| `node scripts/sync-brand-tokens.mjs --check` | EXIT=0 |
| `npm run -s verify:ios:pins` | EXIT=0 — 46 tests, 46 pass |
