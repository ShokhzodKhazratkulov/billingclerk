# Driver TMA upgrade — phase status and pickup notes

Living tracker for the multi-phase `/tma` upgrade described in the `/goal`
brief ("upgrade to world-class, launch-ready mobile app"). Phase 0 shipped;
Phases 1–3 are not started. Update this file at the end of every phase.

Last measured: 2026-07-24, on `feat/tma-phase-0-identity` at `9ec231a`.

## Phase ledger

| Phase | Scope | State |
| --- | --- | --- |
| 0 | Identity decision + portable design tokens + boundary enforcement | **Complete** — this PR |
| 1 | `@telegram-apps/sdk-react` migration + full modern platform surface | **Not started** |
| 2 | Information architecture + screen-stack navigation | **Not started** |
| 3 | Craft pass (skeletons, offline, a11y, pressed states) | **Not started** |
| — | `docs/TMA_HANDOFF.md` + deployed end-to-end driver demo | **Not started** |

## What Phase 0 delivered

**Identity.** `src/components/tma/DESIGN.md` records three candidate directions
(Roadflare, Signal Lane, Night Gauge), the choice of **Signal Lane**, and the
reasoning for rejecting the other two. The memorable device is the route beam: a
short Dispatch Blue rail attached only to the current stop, current inspection
step, or primary action.

**Token source of truth.** `src/lib/tma/core/tokens.ts` is a platform-neutral
TypeScript object — colors as RGB triplets, an eight-step tonal surface ladder,
a seven-step type scale, motion durations and easings as data. React Native will
consume this file directly.

**Generated CSS.** `src/app/tma/tokens.css` is output, never hand-edited:

```sh
npm run generate:tma-tokens
```

`src/lib/tma/token-output.test.ts` fails if the checked-in CSS drifts from the
TypeScript source. `src/lib/tma/core/tokens.test.ts` fails if critical light or
dark contrast pairs drop below WCAG AA.

**Signal rationing is written into the token comments,** per house design
practice: `signal.action` is documented as the only token permitted as a
primary-action fill, green is reserved for money-in/verified/delivered, red for
damage/destructive/exceptions.

**Dark theme is separately authored,** not an inversion. `src/lib/tma/core/theme.ts`
resolves Telegram `colorScheme` and `themeParams` against the authored themes and
rejects host color sets that would break contrast, falling back coherently.

**Mechanical boundary enforcement** (architecture doctrine item 6):
`src/lib/tma/tma-boundaries.test.ts` walks the real TMA client import graph with
the TypeScript compiler API and fails the build if `core/` reaches for
react-dom/DOM/Telegram/Next, or if anything outside `platform/` touches the
Telegram SDK. This is a real graph walk, not a grep.

Also included, beyond the Phase 0 brief: a Playwright TMA UI harness
(`e2e/tma-ui-*.ts`, `playwright.tma.config.ts`, wired into CI), a signature-pad
accessibility rewrite adding a keyboard/voice/switch-access typed-signature path
producing the same submitted PNG contract, and portal/toast theme inheritance so
components rendered outside `.tma-root` follow the Telegram scheme.

## Gate results (measured, not asserted)

| Gate | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint .` | 0 errors, 27 warnings (all pre-existing debt) |
| `npx vitest run` | 4,664 passed, 14 skipped, 0 failed |
| `npm run build` | success, `/tma` route emitted |
| TMA subset | 61 tests across 8 files, all passing |

**`npm run check:loc` fails with 3 files, and this branch did not cause it.**
`src/app/api/loads/route.ts` (616), `src/app/api/settlements/route.ts` (689), and
`src/components/load-drawer.tsx` (610) all breach the ceiling identically on
`main` at `761e85b` — verified by checking out main and re-running. The debt came
in with the settlement work in #289/#290 and is tracked separately. Do not let a
future TMA phase absorb blame for it, and do not treat it as a Phase 1 blocker.

**Build note for sandboxed agents:** `npm run build` fails under a restrictive
sandbox with `TurbopackInternalError: creating new process / binding to a port /
Operation not permitted (os error 1)`. That is the sandbox, not the code. Re-run
with the sandbox disabled.

## Phase 1 pickup — start here

Phase 1 is the `@telegram-apps/sdk-react` migration. Nothing is done: the package
is not in `package.json` and `src/lib/tma/webapp.ts` is still the hand-rolled
bridge.

**Read the live docs first.** The brief is explicit that training data is not
trustworthy for platform surface — read `core.telegram.org/bots/webapps` and the
current `@telegram-apps/sdk-react` docs before writing adapter code. Bot API 9.6
is the stated baseline; wire anything newer too.

**There is a deliberate debt marker waiting for you.** `tma-boundaries.test.ts`
declares:

```ts
// Phase 0-only migration exception. Phase 1 replaces this bridge with the SDK
// adapter under platform/ and must remove both this constant and the exception.
const LEGACY_TELEGRAM_BRIDGE = join(SOURCE_ROOT, "lib/tma/webapp.ts");
```

Deleting `LEGACY_TELEGRAM_BRIDGE` and its exception is the definition of done for
the Phase 1 migration. The boundary test then proves no Telegram access survives
outside `platform/`.

**Preserve the three invariants** `webapp.ts` currently guarantees, or Phase 1 is
a regression: (a) version-gating with graceful degradation on old clients,
(b) browser-preview fallback via the SDK's `mockTelegramEnv`, (c) initData read
once into module state and attached as a per-request header.

**Constraint 3 is absolute.** initData is never persisted — not localStorage, not
CloudStorage, not DeviceStorage, not SecureStorage. DeviceStorage holds
in-progress inspection draft *state* only (checklist progress, damage
annotations, upload-queue metadata); photos upload immediately with retry.

**Platform surface still to wire,** each behind a support check with a documented
fallback: BackButton, MainButton with progress states, SecondaryButton (8.0),
haptics, viewport (`expand`, `lockOrientation`, safe-area insets via change-event
subscriptions rather than hardcoded values), theme binding, closingConfirmation,
DeviceStorage (9.0) with CloudStorage then in-memory fallback, SecureStorage
(9.0) for non-auth preferences only, addToHomeScreen/checkHomeScreenStatus (8.0),
downloadFile (8.0), shareMessage (8.0), isActive (8.0), LocationManager (8.0,
optional and version-gated), hideKeyboard (9.1), and `startapp` deep links.

`src/lib/tma/platform/` currently holds only theme writers. The capability
interfaces the brief calls for — haptics, primary action, secondary action, back
navigation, storage, camera, downloads/share, deep links, location, theme source,
app-active state — do not exist yet and are Phase 1's main structural output.

## Open finding — offline photo durability (owner-raised, 2026-07-24)

Photos upload serially straight to R2 and exist only in memory until the ack.
An app kill or crash before that ack loses the photo **silently** — the driver
believes it was captured. `src/components/inspect/photo-section.tsx:155` already
flags the neighbouring hazard ("a photo is still uploading — a late 409 after
sign is silent loss"). This is PRE-EXISTING behaviour, not introduced by the
TMA phases, and the brief calls flaky yard connectivity the NORMAL case.

R2 stays the canonical store; nothing about that changes. The gap is purely the
pre-ack staging buffer. Telegram DeviceStorage cannot serve it (~5 MB per user,
one inspection exceeds it) — that constraint rules out DeviceStorage for BYTES,
not local buffering in general.

**RESOLVED in Phase 2.** `platform/indexeddb-photo-store.ts` stages bytes in
IndexedDB from shutter until R2 acknowledges, and the platform factory now hands
that store to every screen. `core/upload-queue.ts` owns the retry policy: serial
uploads, three attempts before parking, manual retry resetting the budget, and
`canSign` blocking while anything is in flight so a late failure cannot leave the
BOL claiming N photos while the server holds N-1.

Every IndexedDB failure path degrades to the old memory-only behaviour rather
than throwing — a storage error must never block a driver at a pickup — and
`isSupported === false` is the signal that bytes are not durable. `pruneTo`
drops staged bytes once they are safe in R2, since IndexedDB has no size cap to
evict them otherwise.

The reducer lives in `core/` and ports to React Native unchanged; only the
byte-persistence backend needs a native adapter (expo-file-system).

## Phase 1 feature gaps (deliberate, not forgotten)

**downloadFile has no BOL PDF to download.** The brief asks for the signed BOL
PDF on the inspection success screen. This repo has no PDF endpoint for
inspections: the document is an HTML print-doc at
`/inspections/[inspectionId]`, following the existing print-doc pattern. The
capability is implemented and version-gated in
`platform/telegram-viewport.ts`, tested, and ready — it simply has no URL to
point at yet. Wiring it means first adding a PDF render route, which is a
server feature outside the `/tma` client surface this phase owns.

**shareMessage needs a prepared-message server API.** `web_app_share_message`
takes a `prepared_message_id` produced by the Bot API's `savePreparedInlineMessage`
call, which no server route currently makes. Same status: capability
implemented, gated, tested, unwired for want of a server counterpart.

Both are honest Phase 1 gaps and belong in the handoff compliance matrix as
"implemented, not yet reachable from the UI" rather than as shipped features.

## Fixed: TMA Playwright lane broke on any machine with a Sentry DSN

`playwright.tma.config.ts` failed 3 specs locally with:

```
Error: Unexpected mocked API request: POST /api/4511645280108544/security/
```

`mockTmaApis` routes `**/api/**` and throws on anything it did not explicitly
mock. That glob also caught the browser Sentry client's ingest endpoint, which
is literally `/api/<projectId>/security/`, so the app blanked and every
downstream assertion failed — on developer machines only, since CI has no DSN.

NOT a TMA regression: verified by checking out `7991de9` (Phase 0 main, before
the Phase 1 migration) and reproducing the identical 3 failures.

Fixed by scoping the mock to same-origin requests and aborting everything else,
which also stops the lane making real network calls. `/api/tma/settlement` is
now mocked too, so the settlement screen is reachable from any spec.

## Screenshot capture is reproducible now

Phase 0's captures were produced ad hoc, so re-creating a comparable "after"
set meant reconstructing the setup by hand. `e2e/tma-screenshots.spec.ts` pins
it: same 390×844 viewport, same fixtures, same fixed clock, same settle time
past the 220ms motion token. Playwright emits png/jpeg only, so captures are
converted to lossless WebP with sharp, matching Phase 0's format.

```sh
npx playwright test --config playwright.tma.config.ts tma-screenshots
```

It shares the database-free TMA config but is a capture lane, not an assertion
lane — selected by name, never part of a default run.

## Standing rules for every remaining phase

- Money stays integer cents through `src/lib/money.ts`. Never re-derive, never
  float, never `|| 0`.
- Every TMA client module stays zero-server-import (defect class C-8). `npm run
  build` is the only gate that catches a violation.
- Server-enforced rules — statuses, COD, settlement immutability — are never
  client-only (defect class C-2). `/api/tma/*` routes and their tests stay
  intact; additive changes only, each with tests.
- No file over ~600 LOC. `src/components/tma/load-detail.tsx` is the one Phase 2
  is expected to restructure.
- Logic belongs in `src/lib/tma/core/` with vitest coverage; components stay
  presentational. Those tests are what port to React Native unchanged.
- Check every change against `docs/DEFECT_LOG.md` classes before finishing.

## Screenshots

`docs/tma/screenshots/phase-0/` holds light and dark captures of Loads, Load
detail, Delivery inspection, and Settlement at a 390×844 mobile viewport, with a
matching `before/` baseline from `761e85b`. See the README there for capture
method. Later phases should extend this set — the handoff doc requires a
screenshot inventory covering every screen in both themes.
