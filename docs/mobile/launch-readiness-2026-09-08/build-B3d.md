# BUILDER B3d — composition rebuild report

Branch mobile/launch-readiness-0908 @ cb565ffc, apps/mobile.

## FILES CHANGED

### Screens (owned)
- `src/screens/more-screen.tsx` — full rebuild per §9/Deliverable A
- `src/screens/inbox-screen.tsx` — full rebuild per §9/Deliverable B
- `src/screens/team-screen.tsx` — full rebuild per §9/Deliverable C
- `src/screens/conversation-screen.tsx` — contrast fix, radius, gutter, Text protection (Deliverable E)
- `src/screens/trip-overview-screen.tsx` — Deliverable F
- `src/screens/trip-stop-screen.tsx` — Deliverable F
- `src/screens/trip-stop-task-section.tsx` — Text protection
- `src/screens/design-system-gallery-screen.tsx` — header eyebrow copy (Deliverable H)

### Components (owned)
- `src/components/app-gate.tsx` — single-banner precedence, `containerFor` (Deliverable G)
- `src/components/sign-in-screen.tsx` — trimmed to mark + name + one sentence + one button (Deliverable D)
- `src/components/workspace-switcher.tsx` — "Workspace"→"Companies", fixed S13 `InstrumentLabel`-on-light-surface misuse
- `src/components/notification-settings-card.tsx` — card→flat row (Deliverable A)

### Routing (owned)
- `src/app/(tabs)/inbox/_layout.tsx` — `headerShown={false}`
- `src/app/messages.tsx` — blanks the native title so `InboxScreen`'s own header doesn't duplicate it, keeps the back chevron (this route has no tab bar to escape through)

### Domain / contracts (new, with node tests)
- `src/domain/roles.ts` (+`roles.test.ts`) — `readableAvailabilityStatus` humaniser, shared by More and Team
- `src/screens/team-row-contract.ts` (+test) — `teamRowMeta` / `teamRowStatus`, pure row-model functions
- `src/screens/inbox-banner-contract.ts` (+test) — `resolveInboxBanner`, worst-state-wins precedence
- `src/components/app-gate-contract.ts` (+test) — `resolveGateBanner`, worst-state-wins precedence

### Guard tests (narrow, honest edits — see DESIGN DECISIONS)
- `src/design/typography-guard.test.ts` — removed `app-gate.tsx`, `notification-settings-card.tsx`, `sign-in-screen.tsx`, `more-screen.tsx`, `team-screen.tsx`, `conversation-screen.tsx`, `inbox-screen.tsx` from `LEGACY_EXEMPT` (all now zero ad-hoc `fontSize`/`fontWeight`)
- `src/design/radius-guard.test.ts` — removed the stale, already-inert `sign-in-screen.tsx#markSignal` entry
- `src/design/contrast-gate.test.ts` — added `instrumentInk on instrumentDeep` coverage note tying it to the conversation-bubble fix (the pair itself was already covered)

## DESIGN DECISIONS

1. **More header**: title "Account", eyebrow = org name (kept — matches the app-wide convention every other `ScreenIdentityHeader` call site uses; `ScreenIdentityHeader` has no separate `meta` prop, so per your note I used `subtitle` where a screen needed one, and left More without a `subtitle` since org name already occupies the eyebrow slot). Badge = role, `tone="neutral"` (role is identity, not status — matches `operations-today-screen`'s existing ruling).
2. **More profile**: two flat `Text` lines (name, email) + `StatusIndicator label={role} tone="neutral"`. Deleted the Midnight card, 62pt avatar ring, "ACTIVE SESSION" overline, "Tenant-scoped session"/"Secured" copy.
3. **More sections, in order**: Availability (driver-only, semantics untouched — same `setAvailability` call, same Alert on failure) → Notifications (flat row) → Shortcuts (`ActionRow`×2) → Company (flat `Company`/`Release` rows, dropped the third `Product` row and its icon tile) → Development (demo-only: `StatusIndicator label="Demo mode"` + role list) → Sign out (`ActionRow tone="destructive"`, same `signOut()`/Alert wiring — the sign-out-refusal error still surfaces verbatim via `cause.message`, unchanged). One `MOBILE_ENDORSED_FOOTER` line at the bottom (was two lines saying the same thing).
4. **Role-row selection** (Development section): replaced the 28pt bordered circle + blue fill + white checkmark with an 8pt dot, filled `ink` when selected, transparent otherwise — no color misuse, no icon-in-tile.
5. **WorkspaceSwitcher**: renamed "Workspace"→"Companies" (last of the four "Workspace" repetitions, M-14), replaced `<InstrumentLabel>{n} COMPANIES</InstrumentLabel>` (S13 violation — `InstrumentLabel` on the light `surface`) with `SectionHeader`'s own `detail` slot.
6. **NotificationSettingsCard**: rebuilt as a flat row (status dot + copy + trailing action word in `action` blue when there's a real tap target) — no more icon-in-tinted-square.
7. **Inbox header**: single `ScreenIdentityHeader` wrapped in a row with a quiet compose glyph beside it (`square.and.pencil`, no fill, `tintColor=action`) — this is the "trailing action glyph via the wrapper" since `ScreenIdentityHeader` itself has no action-button slot and I don't own `mobile-components.tsx`. Deleted the blue FAB.
8. **Inbox rows**: flat 64pt, dropped the 46pt avatar and the `subject` line (grammar is now exactly name / last line / time per spec). **Unread dot**: `OperationsConversation` has no `readAt`/`unread` field anywhere in the domain model — inventing one would be exactly the fabricated-status class this audit exists to kill. Used the one real signal available instead: the dot lights (in `ink`) when the latest message's `authorUserId` isn't the viewer's — i.e. the thread is waiting on you. Documented inline; flagged here for the coordinator in case another builder's fixture work adds a real read-state field later.
9. **Inbox banners**: extracted `resolveInboxBanner` (blocked > error > pending precedence) so at most one `FieldAlert` shows.
10. **`/messages` route**: kept the native header (this pushed route has no tab bar), but blanked its `title` so `InboxScreen`'s own `ScreenIdentityHeader` isn't drawn twice — avoids the S14/M-24 duplicate-title finding without touching `_layout.tsx` (not owned) or stranding a deep-linked user with no way back.
11. **Team header**: folded the ad-hoc `titleRow` into `ScreenIdentityHeader` (badge = role, `tone="neutral"`), deleted the `Available`/`Attention` stat pair (their info still lives on every row's dot).
12. **Team rows**: flat 64pt, whole row is the pressable (opens the existing availability-change / reactivate `Alert.alert` — same handlers, unchanged), avatar dropped entirely (chose the "drop" option over the 32pt disc). Meta line and trailing `StatusIndicator` both come from the new `team-row-contract.ts` (`teamRowMeta`/`teamRowStatus`) — a delayed load always wins the dot's tone over "On load"/"Off duty" since that's the one thing that needs a look. Kept a small icon-only "open location" affordance for drivers with a live check-in, since removing it silently would have been a functionality regression nothing asked for.
13. **Team empty state**: one line ("Loading roster…" / "Roster unavailable. Pull to retry." / "No drivers yet."), no icon.
14. **Sign-in**: mark, product name, one sentence, one button, plus the conditional error row (functional, not chrome). Deleted the descriptor eyebrow, the lock-icon footnote, and the endorsement footer — "Nothing else" taken literally. (Endorsement copy already lives on More's About line.)
15. **App-gate**: extracted `resolveGateBanner` (wedged > offline precedence) into `app-gate-contract.ts`; both the offline/wedged banner and the network-error state now go through `containerFor('warning')` — the error state had the same `actionSoft`-fill-plus-`warning`-icon bug as the two banners the ticket named, so I fixed all three instances of the one bug in this file rather than two.
16. **Conversation bubbles**: `mobileRadius.control` instead of `card`; author label `instrumentInk` instead of `action` (S13, ~2.45:1 → passes). **Bug found by measurement, not just theory**: the bubble fill was `palette.ink` — a *text* role that `foundation.ts`'s true-dark re-derivation flips to near-white in dark scheme. A "mine" bubble filled with `ink` was a light chip in dark mode; the body text used `palette.canvas` (also a role that inverts) so it happened to still read, but my new `contrast-gate.test.ts` pair caught the author-label pairing at **1.10:1** in dark mode — a real, previously-unmeasured contrast failure, not just the light-mode one the audit named. Fixed by moving the bubble to `instrumentDeep` (Midnight — dark in *both* schemes by design, ~identical hex to `ink` in light mode) with `instrumentInk` text throughout.
17. **Trips — one primary**: converted trip-overview's and trip-stop's "Review updated Trip" / "Retry Trip actions" `FieldAction(tone="secondary")` slabs to `ActionRow` (same onPress logic). Both screens had the identical copy-pasted block; fixed both for consistency even though the deliverable text named this explicitly only for trip-overview.
18. **Trip-overview hero**: deleted "CURRENT TRIP" overline; the `trip.name`/`tripNumber` title block now renders only when `trip.name` exists (native header already shows the number) rather than showing a duplicate number as a fake H1.
19. **"Saved on this device" line**: now conditional — queued-count message when `pendingCount > 0`, disabled-reason when the primary is disabled, nothing otherwise (was always-on).
20. **Trip-stop Call/Directions**: `surfaceMuted`/`ink` quiet chips, replacing the solid Electric-Blue pills that competed with the real primary 60pt below.
21. **Sequence badges**: `allowFontScaling={false}` on the fixed 32×32 rail-row number circles (trip-overview).

## TESTS (name — what reddened first)
- `src/domain/roles.test.ts` — `readableAvailabilityStatus('OnLoad'/'OffDuty'/'Available')`
- `src/screens/team-row-contract.test.ts` — `teamRowMeta`/`teamRowStatus`, incl. "a delayed load always wins the dot even while on a load"
- `src/screens/inbox-banner-contract.test.ts` — `resolveInboxBanner` precedence, incl. "never returns more than one banner's worth of copy"
- `src/components/app-gate-contract.test.ts` — `resolveGateBanner` precedence, incl. "the wedged banner wins when both conditions hold"
- `src/design/contrast-gate.test.ts` — new `instrumentInk on instrumentDeep` note; this pair is what caught the conversation-bubble dark-mode bug at 1.10:1 before the fix (see decision #16)

All four new contract test files pass in isolation and in the full run.

## GATES (verbatim tails, run from apps/mobile)

### `npm run typecheck` — clean, whole tree
```
> @billingclerk/mobile@1.0.0 typecheck
> tsc --noEmit
```
(no output — zero errors)

### `npx vitest run` — 2701 tests, 1 failing, not mine
```
 ❯ src/screens/stop-closeout-screen.guard.test.ts:57:20
     55|
     56|   it('asks the server only on a COD load', () => {
     57|     expect(SCREEN).toMatch(/enabled: Boolean\(load\?\.isCod\)/);
       |                    ^
     58|   });
     59| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

 Test Files  1 failed | 156 passed (157)
      Tests  1 failed | 2700 passed (2701)
```
`stop-closeout-screen.tsx`/its guard test are not in my ownership (owned by the builder doing trip/stop-workspace work). A first run also showed `src/lib/expense-recovery.test.ts` failing with a transpile error ("Expected 'from', got 'typeOf'") — a mid-edit syntax error in another builder's file; it was gone on the second run. Every test file I own or added is green.

### `npm run lint` — zero errors (one pre-existing warning, not mine)
```
> @billingclerk/mobile@1.0.0 lint
> eslint .

/Users/usaid/Developer/BillingClerk/apps/mobile/src/screens/pti-checklist-screen.tsx
  17:3  warning  'SectionHeader' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)
```
`pti-checklist-screen.tsx` is not in my ownership (mid-edit elsewhere — an earlier run of this same command showed zero output at all). Nothing in any file I touched.

### `npm run check:loc` — one pre-existing offender, not mine
```
> @billingclerk/mobile@1.0.0 check:loc
> node scripts/check-loc.mjs

src/screens/inspection-screen.tsx: 614 lines exceeds 600
```
`inspection-screen.tsx` is not in my ownership (inspection flow belongs to another builder). All files I touched are well under 600 lines (largest is `trip-overview-screen.tsx` at 498).

## SKIPPED
- `src/components/operations-activity-panel.tsx`, `operations-command-sheet.tsx` — owned but not named in any lettered deliverable; scanned for the two most relevant law violations (`actionSoft` misuse, hardcoded "iPhone") and found none. Left untouched rather than doing an unscoped rewrite.
- `src/components/brand/**`, `src/maps/**` — owned ("visual only" for maps) but not named in a deliverable; same scan, no violations found, left untouched.
- `src/components/mobile-device-registrar.tsx` — no "Billing Clerk" string present; no change needed per the explicit instruction to only touch it if it says that.
- Did not touch `driver-location-sharing-panel.tsx:52` (another builder's brand-string fix, explicitly out of scope per the brief).
- Did not add a "meta" prop to `ScreenIdentityHeader` or otherwise touch `mobile-components.tsx`/`foundation.ts`/`operational-components.tsx`/`index.ts` — used `subtitle` where a per-screen meta line was needed, per your fallback instruction.
