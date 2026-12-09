# BUILDER B3c — composition rebuild: load detail, stop workspace/closeout, inspection, PTI

Branch mobile/launch-readiness-0908, tree includes concurrent work from 4 sibling builders. All gates below run from `apps/mobile` against the full tree.

## FILES CHANGED

### A. Load detail
- `src/screens/load-detail-screen.tsx` — deleted the "ACTIVE LOAD" overline + duplicate load-number H1 (native header already shows it); hero now opens with vehicle line (bumped to `title` role) + inline `StatusIndicator`, then VIN, then customer; delay alert and the "Load unavailable" mark now use `containerFor(detail, 'warning'|'neutral')` instead of a hand-picked `actionSoft` fill; `MOVEMENT`/`HANDOFF NOTES`/`FINANCIALS` overlines replaced with `SectionHeader`; Handoff Notes section is hidden entirely when no note is present; rhythm literals replaced with `mobileLayout.screenGutter/sectionGap/bottomClearance`.
- `src/screens/load-detail-contract.ts` (+`.test.ts`) — added `loadHandoffNotes()` (only-present notes, in pickup/delivery/special order) backing M-11.
- `src/components/operations-activity-panel.tsx` — "ACTIVITY" overline → `sectionTitle`; empty state is "No activity yet" (was "No operational activity yet"); a transport error now renders "Couldn't load activity" + a muted retry glyph instead of amber "History unavailable" text (M-10).

### B. Stop workspace
- `src/screens/stop-workspace-contract.ts` — `STOP_WORKSPACE_COPY.awaiting` → "Not inspected" (was "Not inspected yet"); `onDevice`/`reportedOnDevice` shortened to row-sized dot+word ("Not sent · {device}", "Reported · {device}"); added `rowTone()` so an unremarkable "awaiting" car reads neutral/info, upgrading to amber only when the vehicle carries a real (unwaived) exception (M-33).
- `src/screens/stop-vehicle-row.tsx` — moved the vehicle row's `StatusIndicator` from a right-hand column (which squeezed the title) to a full-width line under the title; awaiting-without-exception now resolves to `StatusIndicator tone="neutral"` instead of a warning pill.
- `src/screens/stop-workspace-screen.tsx` — header badge no longer carries the date as a blue-dot pill (M-25); date moved into `subtitle` (meta text), badge now shows a real state ("Open"/"Done", neutral/success); deleted the "Report problem" dead-end control (no real delay/problem sheet exists to reuse — confirmed by grepping `today-next-stop.tsx`, whose own "Report problem" just navigates to this same screen); rhythm literals replaced with `mobileLayout` tokens. Left the disabled-primary("Complete…")+reason pattern untouched — MOBILE_COMPOSITION_SPEC §5 explicitly says to keep it.

### C. Stop closeout
- `src/inspection/stop-closeout-model.ts` (+`.test.ts`) — `CloseoutRefusalView` gained a `detail` field carrying the refusal's own server prose (or `null`), and the screen no longer falls back to the COD authority sentence for every refusal (M-36); added `STOP_CLOSEOUT_COPY.signedNotSent` and `isSyncPending` detection (refusal reason is `inspection_missing`/`inspection_unsigned` AND this device's own accounting shows nothing left awaiting) so a signed-but-unsynced car reads "Signed on this device, not sent yet — sync to complete" instead of the server's "still needs its inspection" (M-32); `onDevice`/`queued` copy now take an injected `deviceName` instead of a hardcoded "iPhone" (S6).
- `src/screens/stop-closeout-screen.tsx` (+`.guard.test.ts`) — `fetchCodPrompt` query gated on `!isDemo` (M-41); "Try again" and "Report COD" converted from secondary `FieldAction`s to `ActionRow`s, leaving "Complete pickup/delivery" as the one primary (S11); refusal detail now reads `model.refusal.detail` (server prose) instead of always appending COD authority; rhythm literals replaced with `mobileLayout` tokens.

### D. Inspection
- `src/screens/inspection-screen.tsx` (+`-contract.ts`/`.test.ts`) — `SyncStatusBanner` (the "0 items synced" card) now renders only for a real failure or an active message, never as a permanent status card (M-30); added `inspectionSyncStatus()` pure helper (moved out of the screen to stay under the 600-LOC ceiling) shared between the banner and the new fold line; wired `signed`/`onBack` into `InspectionFooter`.
- `src/screens/inspection-step-content.tsx` — photos-step progress card: dropped the blue "INSPECTION EVIDENCE" overline and the giant `0%`, keeping the Midnight card, the "n of 8 photos" title (unchanged copy, already correct), the progress bar, and folding routine sync state into one quiet line beneath it; angle grid tiles now distinguish captured-not-synced (ink tile + checkmark) from synced (green tile + cloud-check), instead of turning green on capture alone (M-28); the sign-step's "Evidence required" banner now uses `containerFor(palette, 'warning')` instead of an `actionSoft` fill with amber text (S3).
- `src/screens/inspection-status.tsx` — `InspectionGate`'s error mark also fixed via `containerFor` (same S3 pattern); `InspectionFooter` gained `signed`/`onBack` — once `session.signedAt !== null`, the footer stops offering Back/Continue/Finish and shows a `StatusIndicator` "Signed" + one primary "Back to stop" (`router`-equivalent `onClose`), instead of leaving "Finish delivery" enabled after Finish already succeeded (M-31).
- `src/inspection/inspection-review-contract.ts` (+`.test.ts`) — added `REQUIRED_PHOTO_COUNT`, `requiredPhotoCoverage()` (dedups by required angle so a re-picked/superseded original is not double-counted), `isSupersededEvidence()`, and `evidenceTilePresentationFor()` (labels a superseded original "Replaced" instead of "Synced"/"Saved locally") — fixes M-26; `reviewSummaryLine` now takes `photoTotal` and renders "N of 8 photos …" instead of a raw count.
- `src/screens/inspection-review-evidence-grid.tsx` — uses `evidenceTilePresentationFor` so a superseded photo reads "Replaced".
- `src/screens/condition-diagram-screen.tsx` — "Suv Outline · Schematic, Not To Scale" → "SUV outline · schematic, not to scale" (M-29): removed the blanket `textTransform: 'capitalize'` and added a `bodyTypeLabel()` helper that only uppercases the one real acronym; `vin` style literal migrated to `label` role; rhythm tokens applied.
- Typography migrations off ad-hoc literals to the canonical 15-role scale (§F), each file's `LEGACY_EXEMPT` entry then removed so the guard actively enforces it going forward: `src/design/inspection/inspection-components.tsx` (14 literals — the worst offender named in the audit), `src/design/inspection/camera-evidence-capture.tsx`, `src/design/inspection/condition-diagram-panel.tsx`, `src/design/inspection/signature-field.tsx`, `src/components/vehicle-waiver-sheet.tsx`, `src/screens/inspection-screen.styles.ts` (also deleted the now-dead `percent`/`cardEyebrow`/`progressRow*` styles it carried for the removed giant-percentage card). Recalibrated `SyncStatusBanner`'s dynamic-type multipliers (1.25→1.15, 1.5→1.35) to match the migrated `label`/`micro` role sizes, with the guard test's math comment updated to match.
- `src/design/inspection/inspection-components.tsx` — marker-code `<Text>` in `DamageAnnotation` gets `allowFontScaling={false}` (M-43).

### E. PTI
- `src/screens/pti-success-screen.tsx` — Streak stat deleted, leaving Defects alone (M-45); "Server confirmed." only appears when `!isDemo` — demo (which settles `acknowledged` locally, no real server) now says "Saved." instead; hero fill/glyph now come from `containerFor` (fixes the queued-state actionSoft-blue-fill + amber-glyph mismatch, S3); "Send now" and "View inspection history" converted to `ActionRow`s, leaving "Done" as the one primary (S11).
- `src/screens/pti-checklist-screen.tsx` — dropped `ScreenIdentityHeader` entirely for the loaded-checklist view (native header already says "Pre-trip/Post-trip inspection"); body now opens with the equipment identity as the object (`title` role), replacing both the duplicate "PRE-TRIP INSPECTION" eyebrow and the ad-hoc "INSPECTING" overline; the `{n}/{total}` progress moved to plain meta text instead of the header's default-green badge pill; the per-section title+hint (previously hand-rolled `Text`s) now uses `SectionHeader`.
- `src/screens/pti-review-screen.tsx` — same header removal (native header says "Review & sign"); summary block is now flat (no `successSoft`/`dangerSoft` card fill for "no defects") — green is spent once, on the final "Safe to operate" verdict line, not on a decorative slab (M-46).
- `src/screens/pti-defects-screen.tsx` — replaced the eyebrow+title+badge triple ("PTI SAFETY"/"Open defects"/"N open" — three labels, one fact) with a single meta line; deleted the permanent "Two-step safety release" banner (the same sentence already lives in the repair `Alert.prompt`, said once, when relevant); "Record completed repair" blue link-text → muted text + chevron (the card is already the pressable).
- `src/screens/pti-history-screen.tsx` — same header-duplication fix (native header already says "Inspection history").
- `src/screens/pti-item-row.tsx` — "Critical" badge now uses `containerFor(palette, 'warning')` instead of an `actionSoft` fill with amber text (S3).

### F / cross-cutting
- `src/components/driver-location-sharing-panel.tsx` — "Billing Clerk will send auditable check-ins…" → `${MOBILE_PRODUCT_IDENTITY.name}` (Haulspan) (M-39).
- `src/design/typography-guard.test.ts` — shared file, edited alongside sibling builders throughout; net effect of my edits: removed every file I fully migrated from `LEGACY_EXEMPT` (inspection-components.tsx, condition-diagram-screen.tsx, camera-evidence-capture.tsx, condition-diagram-panel.tsx, signature-field.tsx, vehicle-manifest.tsx, vehicle-waiver-sheet.tsx, all six pti-*.tsx files, driver-location-sharing-panel.tsx, driver-workflow-panel.tsx, operations-activity-panel.tsx, condition-mark-editor.tsx, guided-inspection-camera-screen.styles.ts, stop-feedback-sheet.tsx — the last few were already literal-free), shrinking the exempt set from the vehicle-manifest.tsx/vehicle-waiver-sheet.tsx starting point down to the 3 remaining entries not in my ownership (header-fallback-back-button.tsx, operations-command-sheet.tsx, design-system-gallery-screen.tsx). Never widened it.

## DESIGN DECISIONS
- **Pushed-screen header law applied consistently**: everywhere a screen had both a native header title and a `ScreenIdentityHeader`/ad-hoc eyebrow repeating it (load detail, pti-checklist, pti-review, pti-defects, pti-history), I dropped the redundant component and opened the body with the object — same treatment load-detail already needed, generalized to the PTI screens since M-46's fix (drop the duplicate overline) is the same law.
- **`containerFor` used everywhere I found a hue mismatch**, not just the ones named line-by-line in FINDINGS: `inspection-status.tsx`'s `InspectionGate`, `inspection-step-content.tsx`'s "Evidence required" banner, and `pti-item-row.tsx`'s "Critical" badge all had the same `actionSoft`-fill-with-amber-content bug as the explicitly-flagged sites (S3 is systemic; I grepped `actionSoft` across every owned file to catch the rest).
- **Required-badge props (`badgeLabel`, `eyebrow`) that can't be omitted**: `ScreenIdentityHeader` requires both. Where the spec says "X pill → meta text" (stop-workspace's date, pti-checklist's progress count), I moved the value into `subtitle` and repurposed the badge for a genuine status word instead of leaving a decorative/wrong-toned pill in place — never widened the badge's job back into decoration.
- **"Report problem" deleted, not rewired**: grepped `today-next-stop.tsx`'s own "Report problem" — it only navigates to this same Stop Workspace, so there is no real delay/problem-report sheet anywhere in the app to reuse. Per the explicit fallback instruction, deleted the control.
- **Kept the stop-workspace primary/closeout button pair as-is**: MOBILE_COMPOSITION_SPEC §5 explicitly names this screen's disabled-primary-with-reason pattern as one to *keep*; `model.closeout.enabled` is provably `false` whenever `model.primaryAction` is non-null (both derive from the same `awaiting` set in `stopAccountability`), so only one is ever visually live at a time already.
- **`inspectionSyncStatus` extracted to `inspection-screen-contract.ts`**: `inspection-screen.tsx` was already at 599/600 lines before my changes; folding the sync-state precedence into a tested pure function (rather than inlining a second copy of the ternary) kept the screen under the LOC gate and gave the photos-step fold line and the banner the same source of truth.

## TESTS (name — what reddened)
- `load-detail-contract.test.ts` — new `loadHandoffNotes` suite (empty/present/whitespace-only) — nothing existing reddened, additive.
- `stop-closeout-model.test.ts` — new tests for `signedNotSent` wording (M-32, both directions) and refusal `detail` (M-36, both the no-known-copy and has-known-copy cases); one authoring bug caught and fixed in review (`.not.toContain` on a `null` value — invalid vitest combination) before the suite went green.
- `inspection-review-contract.test.ts` — new `requiredPhotoCoverage`/`isSupersededEvidence`/`evidenceTilePresentationFor` suites (M-26); existing `reviewSummaryLine` tests updated for the new `photoTotal` field and "N of TOTAL photos" text.
- `inspection-screen-contract.test.ts` — new `inspectionSyncStatus` suite (precedence: working > failed > queued > synced).
- `stop-closeout-screen.guard.test.ts` — `enabled: Boolean(load?.isCod)` assertion updated to match the `!isDemo &&`-gated expression; added a dedicated M-41 guard asserting `!isDemo` specifically (not just `authenticationKey !== null`, which stays truthy — `'demo'` — in demo mode).
- `inspection-components.guard.test.ts` — `SyncStatusBanner` multiplier assertions (1.25/1.5) and their math-justifying comments updated to 1.15/1.35 after the role migration changed the underlying font sizes (12/10 → 13/11).
- `typography-guard.test.ts` — no assertions changed; `LEGACY_EXEMPT`/`SINGLETON_ALLOWLIST` shrunk only.

## GATES (verbatim tails, from `apps/mobile`, run last)
```
$ npm run typecheck
> @billingclerk/mobile@1.0.0 typecheck
> tsc --noEmit

$ npx vitest run
 Test Files  157 passed (157)
      Tests  2719 passed (2719)
   Start at  02:21:05
   Duration  3.05s

$ npm run lint
> @billingclerk/mobile@1.0.0 lint
> eslint .
(no output — clean)

$ npm run check:loc
> @billingclerk/mobile@1.0.0 check:loc
> node scripts/check-loc.mjs
Mobile LOC gate passed for 480 files (max 600).
```
(`inspection-screen.tsx` landed at exactly 600/600 after the `inspectionSyncStatus` extraction — verified the gate's comparison is strict `>`, so 600 passes.)

## SKIPPED
- `pti-today-card.tsx` — M-37 (unlabeled "12" streak pill) and the "12 STREAK" it shares with the success screen's now-deleted stat: **not mine** (not in the owned-files list); left untouched.
- `driver-workflow-panel.tsx`'s offline-pending row (`actionSoft` fill, neutral ink text, no amber content) — not the S3 mismatch pattern (fill and text agree; no amber-on-blue), and not named in FINDINGS/audit for this file. Left as-is rather than guess at intent.
- No blanket `maxFontSizeMultiplier` sweep across every pre-existing `<Text>` in `inspection-components.tsx`/`pti-item-row.tsx` beyond the specific M-43 site and the ones I newly wrote — S8's "half the app has zero coverage" gap is real but far larger than this track's scope; only the elements I touched or that were explicitly named got the fix.
- `condition-mark-editor.tsx`, `guided-inspection-camera-*.tsx`, `inspection-camera-guide.tsx`, `vin-capture-sheet.tsx`, `stop-vin-gate.tsx`, `stop-feedback-sheet.tsx`/`stop-feedback-actions.ts`/`stop-feedback-host-contract.ts` — audited for the three concrete law violations (literal fontSize/fontWeight, `actionSoft`+non-action content, hardcoded "iPhone"); all were already clean, so no edits were needed and none are called out above.
- Did not attempt the PTI checklist's "Back / Next / Review & sign" three-button footer (S11 PER-SCREEN note): at most two of the three ever render simultaneously (Back is mutually exclusive with the terminal-section state), and Back is already `tone="secondary"` — already one primary, so left unchanged rather than restructure a footer another builder may also be touching.
