# Driver TMA — handoff

The `/tma` Telegram Mini App, rebuilt across four phases. This document is the
reviewer's map: what shipped, what was decided and why, what is deliberately not
done, and what a React Native port inherits.

Written 2026-07-24. Branch history: PR #291 (Phase 0), #292 (Phase 1), #293
(Phase 2), and the Phase 3 PR this document ships in.

## What shipped, per phase

### Phase 0 — identity and design tokens

`src/components/tma/DESIGN.md` records three candidate directions and why two
lost. **Signal Lane** won: cool road-slate surfaces, near-black ink, one electric
Dispatch Blue. It stays legible in direct sun, reads calm in a dark cab, and
leaves green and red unambiguous for money and damage. The memorable device is
the route beam — a short Dispatch Blue rail attached only to the current stop,
inspection step, or primary action.

`src/lib/tma/core/tokens.ts` is the source of truth: RGB triplets so Tailwind
alpha modifiers work, an eight-step tonal surface ladder (depth through tone, not
borders), a seven-step type scale, motion as data (140ms interaction, 220ms
screen, `cubic-bezier(0.22, 1, 0.36, 1)`). `src/app/tma/tokens.css` is generated
output via `npm run generate:tma-tokens`, never hand-edited; a test fails on
drift, another fails if a critical contrast pair drops below WCAG AA.

Signal rationing is written into the token comments: `signal.action` is the only
token permitted as a primary-action fill, green means money-in/verified/delivered,
red means damage/destructive/exception, amber means delay/caution.

Dark is separately authored on its own base, not an inversion.
`core/theme.ts` resolves Telegram `colorScheme` and `themeParams` and rejects host
colour sets that would break contrast, falling back coherently.

### Phase 1 — platform capabilities

`core/capabilities.ts` declares 14 interfaces the UI consumes: haptics,
primary/secondary action, back navigation, theme, viewport, draft storage, photo
blob staging, file transfer, location, app state, home screen, host UI, deep
links. Pure TypeScript — no React, no DOM, no Telegram.

`platform/` holds the only code that touches `window.Telegram`. The hand-rolled
`webapp.ts` bridge is deleted, and the boundary test passes with **no
exceptions**: `core/` cannot reach for react-dom/DOM/Telegram/Next, and nothing
outside `platform/` may touch the Telegram SDK. Violations fail the build rather
than a code review.

### Phase 2 — information architecture

Home is **Today**, not a menu: what needs doing now, then what is coming, then
the money. Navigation is the declarative registry in `core/routes.ts` interpreted
by the page — a pure reducer owns the screen stack, the host BackButton pops it,
and deep links resolve against the registry rather than being parsed inline.

Load cards carry stage, route as one movement, vehicle and VIN, driver pay, an
urgency-coloured due window, and the next action in plain words. COD is a loud
first-class badge with the amount.

Photo bytes are staged in IndexedDB from shutter until the server acknowledges
them, closing a silent-loss window described below.

### Phase 3 — craft

Content-shaped skeletons, pull-to-refresh with the gesture math in `core/`,
shimmer and spin that both stop under `prefers-reduced-motion`, pressed states on
every interactive surface, and honest empty and error states.

## Compliance matrix — every platform feature

Minimum versions cross-verified against **two first-party sources**: the live
`core.telegram.org/bots/webapps` changelog and the `@since` annotations in the
installed `@telegram-apps/bridge` method types. Where they disagreed with the
project brief, the first-party sources win.

| Feature | Min version | Where | Fallback when unsupported |
| --- | --- | --- | --- |
| MainButton | base | `telegram-buttons.ts` | Screen renders its own primary button; never both |
| MainButton progress | 6.1 | `telegram-buttons.ts` | Button shows without a spinner |
| **SecondaryButton** | **7.10** (brief said 8.0) | `telegram-buttons.ts` | In-page delay control, already present |
| BackButton | base | `telegram-buttons.ts` | In-page back affordance on error states |
| Haptics | 6.1 | `telegram-buttons.ts` | Silent no-op |
| closingConfirmation | 6.1 | `telegram-viewport.ts` | No guard; capture still warns on back |
| showConfirm | 6.1 | `telegram-viewport.ts` | `window.confirm` |
| Viewport expand | base | `telegram-viewport.ts` | Native page scroll |
| safeAreaInset | 8.0 | `telegram-viewport.ts` | Zero insets |
| contentSafeAreaInset | 8.0 | `telegram-viewport.ts` | Zero insets |
| requestFullscreen | 8.0 | `telegram-viewport.ts` | No-op |
| lockOrientation | 8.0 | `telegram-viewport.ts` | No-op; layout is portrait-first regardless |
| isActive | 8.0 | `telegram-viewport.ts` | Reports active, so uploads keep running |
| addToHomeScreen | 8.0 | `telegram-viewport.ts` | Offer not shown |
| checkHomeScreenStatus | 8.0 | `telegram-viewport.ts` | Reports `unsupported`; 3s timeout guards a silent host |
| downloadFile | 8.0 | `telegram-viewport.ts` | Resolves false — **not wired, see gaps** |
| shareMessage | 8.0 | `telegram-viewport.ts` | Resolves false — **not wired, see gaps** |
| LocationManager | 8.0 | `telegram-viewport.ts` | `navigator.geolocation`, then null; every flow works without it |
| DeviceStorage | 9.0 | `telegram-storage.ts` | CloudStorage, then in-memory |
| SecureStorage | 9.0 | — | **Not used.** Nothing needs Keychain-backed storage, and initData must never be persisted |
| hideKeyboard | 9.1 | `telegram-viewport.ts` | No-op |
| Theme params | base | `theme-binding.ts` | Authored Signal Lane theme |
| `startapp` deep links | base | `core/routes.ts` | Unrecognised payload lands on Today |

**Version comparison is numeric per segment** (`core/version.ts`). Lexicographic
comparison ranks `"7.10"` below `"7.9"`, which would have silently disabled
SecondaryButton on every client from 7.10 through 7.99. The test suite pins it.

**initData is never persisted** — not to DeviceStorage, SecureStorage,
CloudStorage, or localStorage. It is read once into module memory and attached as
a per-request header. An empty read is never cached, because a late
`afterInteractive` script load would otherwise poison every subsequent request
with a missing auth header.

## Screenshot inventory

`docs/tma/screenshots/` — every screen, both themes, 390×844 at 2× device scale.

| Phase | Screens |
| --- | --- |
| `phase-0/` | loads, load detail, inspection, settlement (+ `before/` baseline from `761e85b`) |
| `phase-1/` | loads, load detail, settlement |
| `phase-2/` | today, loads, load detail, settlement, profile |
| `phase-3/` | today, loads, load detail, settlement, profile |

Dark captures are driven **only** by Telegram's `colorScheme` while the browser
preference stays light, which proves the app follows the host theme rather than
the host website's.

Regenerate:

```sh
npx playwright test --config playwright.tma.config.ts tma-screenshots
```

## Browser-preview QA

The app runs in a plain browser with a mocked Telegram environment — no database,
no Telegram client:

```sh
npx playwright test --config playwright.tma.config.ts        # all 7 specs
npx playwright test --config playwright.tma.config.ts tma-ui # UI behaviour only
```

For hands-on QA, `npm run dev` and open `/tma`. Without a Telegram host the shell
shows the "open from Telegram" screen after a 5-second boot wait — that is the
correct fallback, not a bug. The Playwright harness (`e2e/tma-ui-harness.ts`)
installs a mock host; use it as the reference for manual mocking.

**Telegram caches Mini Apps hard. Force-close and reopen the app before judging
any deployed change.**

## Judgment calls

Places the spec was open and a decision was made:

1. **Geo is optional at delivery.** LocationManager is version- and
   permission-gated, so requiring a fix would strand a driver whose client is old
   or who declined the prompt. The breadcrumb is written only after the guarded
   status flip commits, so a location failure can never strand a delivered load.
2. **COD reads `paymentMethod`, never `paymentTerms`.** `paymentTerms` is
   free-text off the source document and is not updated when an operator flips
   BILL↔COD, so reading it would let the driver's badge disagree with the
   authoritative column. Pinned by a test.
3. **COD outstanding excludes delivered loads.** That cash has already changed
   hands; counting it would tell a driver they are carrying money they handed
   over days ago.
4. **Unknown money renders as an em dash, never $0.00.** A stored zero would tell
   a driver they worked for free.
5. **Signing is not gated on a complete walk-around.** The server allows any one
   photo because an angle can be physically unreachable at a tight auction slot.
   An incomplete checklist produces a warning naming the missing angles, not a
   block — a client-only gate the server does not enforce is defect class C-2.
6. **Signing IS blocked while an upload is in flight.** Signing mid-upload is how
   a late failure leaves the BOL claiming N photos while the server holds N−1.
7. **A tab press replaces the navigation stack.** Tabs are peers; pushing would
   mean back from Settlement lands on a load detail abandoned minutes ago.
8. **Photo recovery is offered, never automatic.** Silently re-uploading bytes
   from a session the driver may have abandoned could attach shots to the wrong
   inspection.
9. **Three upload attempts before parking.** One dropped request in a yard is
   expected; unbounded retries would spin forever on a permanently rejected
   upload and look like progress. Manual retry resets the budget, because a
   driver who taps it has usually moved somewhere with signal.
10. **`isActive` defaults to true on clients without it.** A wasted retry costs
    far less than a stalled upload queue.

## Known gaps — reported, not hidden

1. **`downloadFile` is implemented but unreachable.** There is no BOL PDF
   endpoint: inspections render as an HTML print-doc at
   `/inspections/[inspectionId]`. Wiring it needs a PDF render route, which is
   server work outside the `/tma` client surface these phases owned.
2. **`shareMessage` is implemented but unreachable.** It needs a
   `savePreparedInlineMessage` server route that does not exist.
3. **Damage annotation is unchanged from the pre-existing flow.** The Phase 2
   brief called for review of it; the existing frame-marker UI was already built
   and tested, so it was left alone rather than rewritten for its own sake.
4. **CI has been dead for this entire effort.** The `verify` job reports failure
   without running a single step: *"recent account payments have failed or your
   spending limit needs to be increased."* Every gate in this document was
   verified locally. **Fix the GitHub Actions billing before trusting CI again.**
5. **`npm run check:loc` fails on three files unrelated to the TMA** —
   `src/app/api/loads/route.ts`, `src/app/api/settlements/route.ts`,
   `src/components/load-drawer.tsx`. They breach identically on `main` at
   `761e85b`, before any of this work. They need their own split PR.
6. **No live-device QA.** Everything was verified in a mocked browser
   environment. Real Telegram clients on real hardware have not been exercised —
   particularly haptics, DeviceStorage on 9.0+, and the home-screen install.
7. **`prefers-reduced-motion` is honoured, but contrast was verified by token
   test, not by a screen-reader pass.** Focus order and labels were reviewed by
   hand; no assistive-technology session was run.

## Port map for React Native iOS

What a native port inherits, honestly estimated.

### Ports as-is (~100%)

- `src/lib/tma/core/` — every module: `tokens.ts`, `theme.ts`, `version.ts`,
  `capabilities.ts`, `routes.ts`, `upload-queue.ts`, `capture-flow.ts`,
  `load-vm.ts`, `statement-vm.ts`, `home-screen-prompt.ts`, `pull-to-refresh.ts`.
  No React, no DOM, no Telegram.
- Every `core/` test — roughly 150 assertions that keep their meaning verbatim.
- `src/lib/money.ts` and `date-utils.ts`, already dependency-free.

### Needs a native adapter (~15 files)

Each `platform/` module implements a capability interface the core already
depends on, so the call sites do not change:

| Interface | Web today | React Native |
| --- | --- | --- |
| Haptics | Telegram HapticFeedback | `expo-haptics` |
| Primary/secondary action | Main/SecondaryButton | Sticky bottom buttons |
| Back navigation | Telegram BackButton | React Navigation header |
| Theme | `themeParams` | Appearance API + the same `tokens.ts` |
| Viewport / safe area | Telegram insets | `react-native-safe-area-context` |
| Draft storage | DeviceStorage → CloudStorage | `expo-secure-store` / MMKV |
| Photo blob staging | IndexedDB | `expo-file-system` |
| File transfer | downloadFile / shareMessage | `expo-sharing` |
| Location | LocationManager | `expo-location` |
| App state | `isActive` | `AppState` |
| Deep links | `startapp` | `expo-linking` |
| Auth header | initData | JWT provider — the interface already abstracts this |

### Gets rewritten (~10 files)

Component markup only: `today-screen`, `loads-pipeline`, `load-card`,
`load-detail`, `load-detail-rows`, `capture-screen`, `settlement-view`,
`profile-screen`, `tma-shell`, skeletons. The view models feeding them do not
change, so a rewrite is a translation of JSX to RN primitives rather than a
redesign.

### Honest estimate

Roughly **55–60% of the TypeScript ports unchanged** (core plus its tests),
**~15% needs new adapters** behind existing interfaces, and **~25–30% is markup
to rewrite**. The percentage that ports is high because business decisions were
kept out of components on purpose — the cost of that discipline was paid during
these phases so the port does not pay it again.

## End-to-end driver flow

Check in → inspect (photos + signature) → deliver → view settlement works in
browser preview. `e2e/tma-signing.spec.ts` drives the real capture and signature
path against the mocked API, including the durable photo staging added in
Phase 2.
