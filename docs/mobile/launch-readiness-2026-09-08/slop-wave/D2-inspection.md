# D2-inspection — driver inspection wizard + its design primitives

Slop-fix wave, 2026-09-08. Worktree `BillingClerk-wt/mobile-slop-0908`, branch
`mobile/slop-fixes-0908`, from main `5d9819ae`. **No commits, no `git add`, no
push** — the coordinator commits these files by name.

**Standing law honoured.** The S2 attestation-visibility ruling
(`docs/mobile/RELEASE_SOURCE_PIN_LOG.md`, 2026-08-16, defect class C-39): a
driver who truthfully ticked a visibility chip ("Dirty vehicle"/"Dark") may sign
with zero condition marks, and the claim is not clean. Nothing here re-blocks
that path. D2-7 fixes the COPY and the readiness display that were calling that
driver's honest record "unstated" while letting them through anyway.

**Frozen files untouched.** `src/screens/guided-inspection-camera-screen.tsx`,
`src/inspection/transport.ts`, `src/inspection/qa.ts`,
`src/providers/app-provider.tsx`, `src/lib/*` — none edited. The frame-assets
invariant holds: `frame-assets.ts` was read, never edited; the static requires
and the doubled `assets/inspection-frames` path are byte-identical.
`scripts/verify-ios-source-provenance.test.mjs` re-run and green (21/21).

---

## Items

### D2-1 — the same fact painted danger and success 500pt apart
*Evidence: `driver__delivery-finished__light.png`.*

**Root cause.** `inspection-components.tsx` carried a hand-written
status→colour map: `failed → palette.danger`, `queued`/`offline` →
`palette.warning`. The amber contradicted this repo's own ruling in
`inspection-review-contract.ts` ("queued is the QUIET default, not a warning"),
and the red title "Sync needs attention" sat over the body "Signed and saved.
Complete the stop when every vehicle is done." Two screen-inches below,
`StoredSignature` filled `successSoft` with a `success` border and green ink —
green rationed to terminal-good, spent on "saved on this phone, not sent" — and
drew a `signature` GLYPH while the actual legal artifact, the image the signer
drew, was never rendered at all. `EvidenceGrid`'s own tile map in the same file
carried the identical "queued is amber" defect.

**Changed.**
- `src/inspection/inspection-review-contract.ts` — `syncBannerPresentation`
  (tone + icon + title + detail per status): queued/offline `neutral`, failed
  `danger` with a title scoped to the SEND ("Evidence not sent yet", not a vague
  summons), syncing `info`, synced `success`. Plus `signedAtLabel(iso)`.
- `src/design/inspection/inspection-components.tsx` — the banner fills with
  `containerFor(palette, presentation.tone)`, so fill/ink/glyph cannot disagree.
  `StoredSignature` is a neutral `surface` card that renders the captured
  signature image with a `StatusIndicator` dot and "Signed 10:58".
  `evidenceStatePresentation`'s `queued` tone → quiet.
- `src/screens/inspection-step-content.tsx` — passes `imageUri` and `signedAt`;
  the label drops "saved offline".

**Proving tests.** `inspection-review-contract.test.ts` — "treats queued and
offline as NEUTRAL, not a warning", "reserves danger for a send that actually
failed", "never titles the danger state with a claim the body can contradict",
"spends green on the terminal-good state alone", full-coverage sweep.
`inspection-components.guard.test.ts` — the banner resolves through
`containerFor`, `palette.warning` and the string "Sync needs attention" are
gone file-wide, `StoredSignature` renders `source={imageUri}` and no success hue.

**Reads now.** Ordinary offline capture is a quiet grey card; only a real send
failure is red; the signed block shows the signature, not a green promise.

### D2-2 — "Retry evidence sync" on the first attempt
*Classifier A. Evidence: `driver__inspection-review__light.png`.*

**Root cause.** `accessibilityLabel="Retry evidence sync"` was a literal on a
control rendered for `['failed','offline','queued']` alike, so a driver who had
never attempted a send was told to retry one. The control was `micro` muted text
on a `surfaceMuted` chip beside an amber/red banner — the alarm shouted, the
remedy whispered.

**Changed.** `syncButtonLabel(status)` in the review contract ("Send evidence
now" for queued/offline, "Retry evidence sync" for failed/blocked) plus
`syncActionOffered` / `syncActionStatus`. The banner renders a
`FieldAction tone="secondary"` (52pt, hairline, ink label) carrying that string.

**Proving tests.** "offers to SEND on the first attempt" / "offers to RETRY once
a send has failed or been blocked" (all four statuses), "offers the control only
while something is still owed"; guard: no hardcoded remedy label anywhere in the
component.

**Reads now.** A first send says "Send evidence now" on a real button; only a
failure says "Retry".

### D2-3 — "Evidence review" opened onto two empty stock car outlines
*Evidence: `driver__inspection-review__light.png`.*

**Root cause.** The review step rendered the section title, then
`ConditionDiagramPanel` × N, then `EvidenceReviewGrid`. With zero marks the
diagrams are two full-width empty panels, so the eight real photos — the
evidence the heading names — started below the fold.

**Changed.** `EvidenceReviewGrid` sits directly under "Evidence review". The
diagrams moved down under their own `sectionTitle` "Condition marks", merged
with the mark list that already carried that title, and collapse to the single
line "No condition marks" when `markCount === 0`.

**Proving test.** `inspection-step-content.guard.test.ts` — "renders the photo
grid BEFORE the condition diagrams" (index ordering: title < grid < diagrams)
and "collapses the diagrams to one line when there is nothing marked on them".

### D2-4 — every completed photo tile drew the checkmark twice
*Evidence: `driver__inspection-photos-done__light.png`.*

**Root cause.** The leading circle rendered `{captured ? '✓' : index + 1}` and
the trailing `SymbolView` rendered `checkmark` off the same condition, so
"captured" shouted at double weight and "synced" — the state that actually
differs — had nothing left to say it with.

**Changed.** The circle keeps "captured"; the trailing slot is
`checkmark.icloud.fill` for synced only, `camera` for an empty slot, and nothing
for a captured-but-unsent photo.

**Proving test.** Guard: the tile block contains `checkmark.icloud.fill` and
neither `name="checkmark"` nor a bare `'checkmark'`.

### D2-5 — four container grammars in one scroll
*Evidence: `driver__inspection-photos-done__light.png`.*

- **(a) `CameraEvidenceCapture`** was a white card holding two bordered
  sub-boxes (card-in-card, spec §0), and the inert "Camera requires a physical
  iPhone" box restated verbatim the fact its own info notice one line above
  already stated. Wrapper deleted, redundant box deleted; the one live control
  is a `FieldAction tone="secondary"` on the canvas, with "Open Settings" as a
  second when the permission notice offers it.
- **(b) `ConditionRow`** — a local 20-radius `surfaceMuted` slab with a chevron
  — is the shared `ActionRow` now: flat row, hairline, canvas. The local
  component is deleted.
- **(c)** "Conditions" was a heading INSIDE the odometer's `fieldCard`, so one
  card held a form field and the header for the content after it while the chips
  below floated with no owner. It is a `SectionHeader` on the canvas now.

**Proving tests.** Guard: `<ActionRow` present and `styles.conditionRow` gone;
`title="Conditions"` is preceded by `<SectionHeader`.

### D2-6 — green success chips stamped wizard progress
*Evidence: `driver__inspection-signcheck__light.png`.*

**Root cause.** A completed step chip filled `successSoft` with a `success`
numeral badge. Green is rationed to terminal good (Delivered / Paid / Synced,
spec §4) and "you walked past this step" is not that — the wizard stamped two
green trophies on a delivery whose evidence had not left the phone, beside a red
banner saying exactly that.

**Changed.** The chips moved to `src/screens/inspection-step-chips.tsx` (also
buying `inspection-screen.tsx` room under the 600-line ceiling) with an
achromatic completed state: `surfaceMuted` fill, ink numeral circle, ink label.

**Proving test.** `inspection-wizard.guard.test.ts` — the chips file contains
neither `successSoft` nor `palette.success`, and still distinguishes `completed`
with ink.

### D2-7 — the primary's state was decorative for the whole wizard
*Evidence: `driver__inspection-start__light.png`, `…review…`, `…signcheck…`.
This is the visual half of smoke #13.*

**Root cause.** Two independent faults.
1. The footer's only disabled path was `finishBlocked` on the last step, so
   "Continue to review" was full-strength blue at 0 of 8 photos and "Continue to
   sign" was full-strength under a live amber blocker. "Finish delivery" was
   full-strength over an empty name and an empty pad; the refusal arrived
   afterwards as a thrown message from `finish-contract.ts`.
2. `reviewConditionClaim(markCount, noDamageAt)` read
   `markCount === 0 && !noDamageAt` as SILENCE and printed amber "Confirm this
   vehicle's condition." — at a driver who had ticked "Dirty vehicle", which the
   S2 ruling and `canFinish` both already treat as a statement.

**Changed.**
- `inspection-review-contract.ts` — `reviewConditionClaim` takes
  `conditions` as a REQUIRED third argument and gains a fourth state,
  `'limited'`, resolved through the shared `conditionsForbidCleanClaim`
  predicate. `reviewConditionClaimLine('limited', conditions)` is NEUTRAL and
  names the chip through `conditionChipList` — the same authority the diagram
  screen's refusal uses, so the two surfaces cannot spell it differently (C-17).
- `inspection-review-contract.ts` — `stepReadiness(step, input)` returning
  `{ready, reason}`: photos = all required angles; review = the S2 three-way;
  sign = name entered AND every outstanding signature captured.
- `inspection-screen.tsx` — `conditionStated` is `conditionExitSatisfied` (the
  EXISTING single authority for "a mark, OR an attestation, OR a chip"), not a
  fourth spelling of it; `signaturesCaptured` uses `requiredSignatureRoles`, so
  a role already staged on disk is not asked for again; `finishBlocked` re-asserts
  `canFinish` on the sign step, which the chips let a driver jump straight to.
- `signature-field.tsx` — new `onInkChange`. `hasInk()` is a ref read, a value
  React never re-renders on, so the footer could not have reacted to the first
  stroke. Only the empty↔drawn TRANSITION is reported (no per-stroke state
  storm).
- `inspection-status.tsx` — the primary is `disabled` with the blocking reason
  in one muted line (the stop-workspace pattern, spec §5).

**Proving tests.** `inspection-review-contract.test.ts` — "reads a ticked
visibility chip as a STATEMENT, never as silence (S2)", "is NEUTRAL for a stated
visibility limitation and names the chip the driver tapped", "lets a stated
visibility limitation through the review step (S2)", per-step readiness and
reason strings, "names all three satisfiers, so the refusal is satisfiable
(C-26)", "always pairs 'not ready' with a reason".
`inspection-step-content.guard.test.ts` — the contract call now carries
`session.conditions`. `inspection-wizard.guard.test.ts` — readiness derives from
the contract, `canFinish` is re-asserted on sign, and the screen re-derives
neither `capture.conditionsRecorded` nor `conditionsForbidCleanClaim`.
`session-capture.test.ts`'s screen guard re-pinned to the property (see Risks).

**Reads now.** The primary is grey until the step is satisfied and says why in
one line; a driver who ticked "Dirty vehicle" reads "Reporting no damage — you
marked Dirty vehicle. A vehicle inspected that way cannot be reported clean." in
muted grey, and Continue is enabled, which is what the S2 ruling always meant.

### D2-8 — the damage diagram was the lowest-contrast object in the legal flow
*Evidence: `driver__vehicle-condition__light.png`, `driver__condition-marker__light.png`.*

**Changed.** `condition-diagram-panel.tsx`: frame `palette.surfaceMuted` →
`palette.surface`, artwork `tintColor` `palette.muted` → `palette.ink`. No asset
path changed.

**Follow-up recorded (not done here).** The 2pt-silhouette / hairline-interior
split is **not achievable with these assets**: each view is ONE PNG carrying body
outline and interior detail (wheel spokes, exhaust) at the same authored stroke
weight, and `tintColor` is a single colour for the whole image. A two-weight
rendering needs re-authored art (or an SVG with separable paths), which is a
separate asset change — deliberately out of scope for a slop-fix wave that must
not disturb the frame-assets invariant. Contrast is the half that was failing
and the half that is fixable from here.

**Proving test.** `inspection-wizard.guard.test.ts` — ink tint on a surface
frame, `surfaceMuted` gone, and `FRAME_ASSETS[bodyType][panel.artView]` still the
source (the invariant).

### D2-9 — three uppercase overlines per screen
*Evidence: `driver__vehicle-condition__light.png`, `driver__inspection-review__light.png`.*

**Changed.**
- `condition-diagram-panel.tsx` — the side label's role `overline` →
  `sectionTitle`. The labels are authored sentence-case already
  (`FRAME_VIEWS`: "Driver side"); only the role was shouting them.
- `condition-diagram-screen.tsx` — "MARKS WITHOUT A POINT" → "Marks without a
  point" as a `sectionTitle`.
- `inspection-screen.tsx` — the "DELIVERY EVIDENCE"/"PICKUP EVIDENCE" eyebrow is
  deleted. The route already sets the native title ("Delivery inspection",
  `app/inspection/[id].tsx`), so the overline restated the header one line below
  it (spec §1: a pushed screen opens with the OBJECT).

**Proving test / guard scope.** `composition-rhythm.guard.test.ts` scopes to
`src/screens/*-screen.tsx`, so `inspection-step-content.tsx` and
`design/inspection/condition-diagram-panel.tsx` are outside it. Rather than edit
that shared guard mid-wave (four other packages are in the same checkout), the
same detector is reproduced in the new `inspection-wizard.guard.test.ts` and
applied to both files, plus an assertion that the screen no longer renders
`styles.eyebrow`. **If the coordinator prefers one guard, fold these three
assertions into `composition-rhythm.guard.test.ts` by widening its `screenFiles()`
glob — noted rather than done.**

### D2-10 — content under the sticky footer, three footer geometries
*Evidence: `driver__inspection-start__light.png`, `driver__photo-check__light.png`.*

**Measured first:** `inspectionStyles.content` already carried
`paddingBottom: mobileLayout.bottomClearance` (124) against a ~88pt footer, so
the clipping in those two screenshots is an overlay footer masking a mid-scroll
position, not a missing clearance. It becomes a real defect with this change,
because the footer now carries a line above its bar (~112pt). So the container is
`mobileLayout.bottomClearance + mobileLayout.sectionGap` (150) — token-composed,
never a fresh literal, so `composition-rhythm.guard.test.ts`'s §8 rule still
holds.

**Changed.** One footer geometry replaces three (full-width single button on
Photos / Back + primary on Review and Sign / status word + right-offset primary
once signed): a left control on every step ("Close" on the first step and once
signed, "Back" in between), the primary on the right, and ONE status line above
the bar. The blocker wins that line when there is one — a driver who cannot move
forward needs the reason more than the sync state, and two stacked lines would
push the bar past the scroll's clearance.

`inspectionFooterStatus(status, {pending})` in `inspection-screen-contract.ts`
resolves the sync state to a SHORT word, because `StatusIndicator` clamps to one
uppercase line. `failed` is deliberately NOT danger-toned there: the failure
already has one channel on this screen (`SyncStatusBanner`), and a second alarm
would be the same fact shouted twice — the exact composition defect D2-1 names.

**Proving tests.** `inspection-screen-contract.test.ts` — the four status
labels, the no-second-alarm rule, and a length ceiling so every label fits one
line. `inspection-wizard.guard.test.ts` — the left slot is unconditional, the
footer renders a `StatusIndicator`, the step content no longer renders a sync
fold line, and the scroll clears the taller footer.

### D2-11 — two form grammars on the sign step
*Evidence: `driver__inspection-signcheck__light.png`.*

The name field's wrapping `fieldCard` is gone — `FieldTextInput` already renders
a label on the canvas over a `control`-radius `surface` input, which is exactly
what the signature pad does. `SignatureField`'s "Clear" moved from
`palette.action` to `palette.muted`: it had been Electric Blue a thumb's width
from the blue Finish primary — the one thing to tap and the thing that erases a
signature, in one colour.

**Proving test.** Guard: nothing between "Legal handoff" and the signer-name
field mentions `styles.fieldCard`; `imageUri={session.signatures` present;
"signature saved offline" gone.

### D2-12 — instructional body inside the progress instrument
"Capture every required view. Each photo is saved on this iPhone before sync."
sat above a numbered grid that already names every view, and its second sentence
was the third statement of the sync fact on that screen (banner, this line, and
the fold line beneath the bar). The whole body and the fold line are gone; the
sync fact is stated once, in the footer status (D2-10).

**Proving test.** Guard: neither "Capture every required view" nor
`styles.syncFoldLine` survives.

---

## Gates (run from `apps/mobile`, `EXIT=` grepped from each log)

| Gate | Exit | Note |
| --- | --- | --- |
| `npx tsc --noEmit` | **0** | |
| `npx vitest run` | **0** | 176 files / 3127 tests passed |
| `node scripts/check-loc.mjs` | **0** | 503 files, max 600 |
| `node scripts/sync-brand-tokens.mjs --check` | **0** | |
| `npx eslint .` | **1** | **not mine** — see below |
| `node --test scripts/verify-ios-source-provenance.test.mjs` | **0** | 21/21, frozen set intact |

**The red lint is a sibling's file.** One error and two warnings, none in a D2
file:
- `src/screens/operations-screen.tsx:81:20` — `react-hooks/set-state-in-effect`
  (error). Not a D2 file.
- `src/screens/stop-workspace-contract.test.ts:15` — unused import (warning).
  Not a D2 file.

Every D2 file is lint-clean. Earlier in the run `src/screens/load-detail-contract.test.ts`
(7 tsc errors, 2 test failures) and `src/domain/refusal.test.ts` were also red
from a sibling's half-applied edit; both were green by the final run.

Inspection guard suites, run explicitly and green:
`inspection-step-content.guard.test.ts` (16), `inspection-wizard.guard.test.ts`
(14, new), `inspection-components.guard.test.ts` (8),
`condition-diagram-screen.guard.test.ts` (13),
`condition-diagram-source.test.ts` (14), **`inspection-camera-assets.test.ts`
(3 — the frame-assets invariant)**, `composition-rhythm.guard.test.ts` (119),
`typography-guard.test.ts` (318), `radius-guard.test.ts` (297).

## Files touched

Product source
- `src/inspection/inspection-review-contract.ts`
- `src/design/inspection/inspection-components.tsx`
- `src/design/inspection/camera-evidence-capture.tsx`
- `src/design/inspection/signature-field.tsx`
- `src/design/inspection/condition-diagram-panel.tsx`
- `src/screens/inspection-screen.tsx`
- `src/screens/inspection-screen.styles.ts`
- `src/screens/inspection-screen-contract.ts`
- `src/screens/inspection-status.tsx`
- `src/screens/inspection-step-content.tsx`
- `src/screens/inspection-step-chips.tsx` *(new)*
- `src/screens/condition-diagram-screen.tsx`

Tests
- `src/inspection/inspection-review-contract.test.ts`
- `src/inspection/session-capture.test.ts` *(its bolt-on screen guard, re-pinned)*
- `src/design/inspection/inspection-components.guard.test.ts`
- `src/screens/inspection-screen-contract.test.ts`
- `src/screens/inspection-step-content.guard.test.ts`
- `src/screens/inspection-wizard.guard.test.ts` *(new)*

Docs
- `docs/mobile/launch-readiness-2026-09-08/slop-wave/D2-inspection.md` *(this file)*

## Risks / things for Codex to check

1. **`session-capture.test.ts` was edited.** It is a session-capture test that
   also carries a source guard over `inspection-screen.tsx`. Its third assertion
   pinned the PROP NAME `canFinish={canFinish(capture)}` × 2, which the new
   footer API no longer has. I re-pinned it to the PROPERTY instead — that the
   sign step is still refused on `canFinish` (`finishBlocked = step === 'sign' &&
   !canFinish(capture)`), that `primaryReady` derives from it, and that BOTH
   footers read the same derived value (`ready={primaryReady}` × 2). The other
   two assertions (`not.toContain('canProceedToSign')`, `canSign: canFinish(capture)`)
   are untouched and still green — the screen takes photo coverage from
   `progress.done === progress.total` specifically to avoid re-introducing a
   `canProceedToSign` call site. **This is a weakened-guard-shaped change and
   deserves a second read.**
2. **No runtime measurement.** This package runs vitest in `node` with no React
   renderer, so nothing here proves a pixel. Every claim above is source-level or
   pure-function level. The screenshot round on the Simulator is what proves the
   composition — in particular: the footer's new height against the 150pt
   clearance, the ink-tinted diagram in DARK scheme (the PNG is tinted
   `palette.ink`, which is near-white on carbon — it should read as a white line
   drawing on a dark card, but I have not seen it), and the signature image
   rendered inside `StoredSignature` (captured via `captureRef` over a
   `palette.surface` canvas, so in dark scheme the stored PNG has a dark
   background and dark-scheme ink — it may render as a near-invisible rectangle
   on a dark card; **worth a dark-mode look**).
3. **`camera-evidence-capture.tsx` and `inspection-status.tsx`** are not named
   literally in this package's file list, but items D2-5(a), D2-7 and D2-10 are
   about them. Edited on that basis. `camera-evidence-capture.tsx` is shared
   with the PTI checklist (`pti-item-row.tsx`) and the design gallery; neither
   caller was changed and both still typecheck, but the PTI photo capture now
   renders without its wrapper card too — **intended, and worth a glance on the
   PTI screenshots**.
4. **`accessibilityLayout` on `CameraEvidenceCapture` is now unused** (its only
   consumer was the deleted `libraryButtonAccessibility` style). Removing the
   prop means editing `pti-item-row.tsx` and `design-system-gallery-screen.tsx`,
   which are outside this package — left in place as dead API, follow-up.
5. **`EvidenceGrid` / `DamageAnnotation` / `DamageTypePicker`** in
   `inspection-components.tsx` are reachable ONLY from
   `design-system-gallery-screen.tsx` — dead in the product. I fixed
   `EvidenceGrid`'s amber-queued tone (same defect class, same file) but did not
   delete them; that is a separate scope call.
6. **`inspection-step-content.tsx` is at 590 lines and `inspection-screen.tsx`
   at 590** — both under the 600 ceiling but with little headroom. The next
   change to either should split the review step into its own module (the guard
   test's path references would need re-pointing).
7. **D2-8's stroke-weight half is not done** and cannot be from code — see the
   follow-up recorded under that item.
