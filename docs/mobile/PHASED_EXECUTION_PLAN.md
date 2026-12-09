# Billing Clerk Mobile — Phased Execution Plan

## Objective

Rebuild Billing Clerk Mobile into a production-grade car-haul application with
coherent role-specific navigation, an original mobile-native visual system,
complete dispatch-to-payment workflows, trustworthy offline behavior, enforced
server-side rules, physical-device verification, and proven field reliability.

The existing TMA-derived mobile design system is not an accepted foundation. The
current navigation repairs are safety improvements only, not completion of the
product architecture or visual foundation.

## Non-negotiable execution rules

- Preserve auth, API, offline-storage, evidence, and native-navigation code only
  after it is verified against the running application and current requirements.
- Treat current mobile styling, tokens, screens, fixtures, and generic
  components as replaceable.
- Complete the driver product before expanding six incomplete role shells.
- Design complete real screens before extracting tokens and components.
- Ship no visible fixture data, dead controls, or UI-only permissions.
- End every phase with a signed Release build and a measurable pass/fail gate.
- Require physical-iPhone validation; simulator validation alone is insufficient.
- Follow `docs/ENGINEERING_STANDARDS.md` and check every change against
  `docs/DEFECT_LOG.md`.

## Phase 0 — Establish ground truth

### Work

- Exercise every current route in the running simulator.
- Capture every screen, navigation path, loading state, error, modal, back
  behavior, and dead end.
- Inventory fixtures, no-op controls, fake toggles, missing APIs, duplicated
  state, and TMA dependencies.
- Classify existing code as Keep, Refactor, Replace, or Delete.
- Map every visible control to a real command, API, permission, or removal.
- Establish baseline crash, startup, memory, network, and accessibility
  measurements.

### Deliverables

- Mobile screen and route census
- Fixture/no-op ledger
- API capability and gap matrix
- Preserve/replace architecture map
- Prioritized defect backlog

### Exit gate

Every visible control and route has an identified behavior and owner. No unknown
or assumed functionality remains.

## Phase 1 — Rebuild product architecture and navigation

Status: **complete for the current executable boundary**

Six roles will not share one superficial information architecture.

### Proposed driver structure

- Today
- Loads
- Inbox
- Earnings
- More

### Proposed operations structure

- Dispatch
- Loads
- Inbox
- Team
- More

Finance and administrative roles receive their own task-oriented structures when
their workflows are implemented.

### Work

- Define each role's jobs, primary objects, and daily decisions.
- Create a complete route graph.
- Establish native navigation rules:
  - Tabs for top-level destinations
  - Stacks for drill-down navigation
  - Native Back for pushed screens
  - Close for modal workflows
  - Cancel with confirmation for destructive abandonment
  - Predictable swipe-back behavior
- Define deep links and notification destinations.
- Define restoration after termination.
- Build low-fidelity clickable flows before visual styling.

### Exit gate

A user can traverse every designed journey and return predictably. There are no
orphan screens, improvised headers, missing back actions, or dead ends.

### Gate result

Passed on the signed iOS 26.5 arm64 Release simulator build. The current
executable shell intentionally exposes only Today/Overview, Loads, and More;
unsupported target destinations stay hidden until their query and command
owners exist. Six-role navigation, native in-app Back, inspection Close,
canonical and legacy cold links, and no-history fallback navigation are
live-verified in the Phase 1 Maestro contracts.

## Phase 2 — Create an original mobile design direction

### Status

**Approved on 2026-07-26.** Implementation and simulator validation are complete
across the current executable boundary. After the initial four screens
established the direction, Phase 2 was reopened because
non-driver Today and More still looked like the old TMA-derived product. The
field-instrument identity now covers role-based Today/Overview, Driver Today,
Loads, More, Load details, Vehicle inspection, native shell chrome, sign-in,
loading, and workspace-error states.

The signed iOS 26.5 arm64 Release build passed the six-role identity and
navigation contracts, compact/standard/large viewport journeys, Light and Dark
appearances, standard and maximum accessibility text sizes, and the previously
completed Reduce Motion navigation/inspection journey. No Phase 2 styling has
been promoted into shared mobile tokens or a reusable component library.

This is not a production-readiness claim. Physical-iPhone camera capture,
manual VoiceOver gesture/rotor use, and the complete real-backend inspection
journey remain unverified. The production authentication screen is aligned in
code but was not live-authenticated in the demo Release build.

### Design thesis

> A precise field instrument for serious transport work: fast to scan, calm
> under pressure, readable outdoors, and unmistakably native to iPhone.

This is not another TMA skin and not a generic card dashboard.

### Work

- Design these four real screens first:
  - Driver Today
  - Loads
  - Load details
  - Vehicle inspection
- Propagate the proven identity, without extracting a system yet, to:
  - Owner, Administrator, Dispatcher, Accountant, and Read-only Today/Overview
  - More and demo role preview
  - Native tab and stack chrome
  - Sign-in, loading, and workspace-error states
- Include real operational density and actual edge states.
- Establish:
  - Typography and numeric hierarchy
  - Semantic operational colors
  - Information density
  - Spacing rhythm
  - Native materials and elevation
  - Status language
  - Iconography
  - Motion and haptics
  - Data visualization
  - Outdoor and night readability
- Design loading, empty, offline, stale, queued, permission-denied, error, and
  destructive states.
- Validate at compact, standard, and large iPhone widths.
- Review high-fidelity screens before creating reusable components.

### Exit gate

The direction is explicitly approved on complete screens. It visibly differs
from the TMA, remains coherent across every current executable surface, and
survives real data rather than placeholder copy.

## Phase 3 — Build the mobile-native design system

Only after complete screens prove the direction will a system be extracted.

### Status

**Implementation complete as of 2026-07-26; physical-device exit evidence
pending.** A mobile-owned Light/Dark semantic foundation drives every executable
native surface. The legacy theme facade has been deleted, and an automated
boundary test rejects TMA imports and raw visual color literals outside the
mobile foundation.

The public system now includes the screen/navigation/action foundation plus
load/vehicle rows, stop timelines, money and status semantics, evidence grids,
permission-aware camera capture, damage annotation and classification,
signature capture, durable sync banners, fields, native form sheets, alerts,
destructive confirmations, reduced-motion behavior, and semantic haptics.
Production load, load-detail, and inspection workflows consume these shared
contracts. The gallery catalogs empty, queued, syncing, synced, failed,
permission-limited, disabled, destructive, editable, and locked states.

The code and simulator portions of the exit gate are complete. A signed
production Release launches to authentication; a separately signed Release QA
artifact passes the complete catalog on compact, standard, and large
simulators, plus Light, Dark, Increase Contrast, maximum Dynamic Type, and the
real Reduce Motion preference. Loads, load detail, and inspection consumers
also pass their end-to-end journeys. Final closure is withheld only because the
paired physical iPhone is unavailable with Developer Mode disabled,
`ddiServicesAvailable: false`, and no device tunnel; physical VoiceOver,
camera-permission, and haptic evidence cannot honestly be claimed before then.

### Work

- Remove mobile reliance on TMA visual tokens.
- Create mobile-specific semantic tokens:
  - Background and surface roles
  - Text hierarchy
  - Operational statuses
  - Spacing
  - Shape
  - Motion
  - Haptics
  - Type scales
- Build purpose-specific primitives:
  - Native screen scaffold
  - Navigation bars and action bars
  - Load and vehicle rows
  - Status indicators
  - Stop timelines
  - Money displays
  - Evidence grids
  - Camera overlays
  - Damage annotation
  - Signature capture
  - Offline and sync banners
  - Fields, sheets, alerts, and destructive confirmations
- Add a development component gallery and screenshot regression suite.
- Support Dynamic Type, VoiceOver, high contrast, reduced motion, dark mode, and
  44-point targets.

### Exit gate

All primitives demonstrate every important state. No screen imports TMA visual
tokens, and accessibility checks pass before feature expansion.

## Phase 4 — Complete the driver golden path

### Status

**Implementation and signed-Release simulator gate complete as of
2026-07-27; staging and physical-device exit evidence pending.** The native
client and server now share one ordered eight-command workflow from assignment
acknowledgement through completed earnings. Server commands are assigned-driver
and tenant scoped, serialized, idempotent, audited, VIN-gated, and blocked when
required signed pickup or delivery evidence is incomplete.

One explicit fresh install of the signed arm64 Release artifact completed the
entire driver journey without segment relaunches on iOS 26.5. The run selected
18 real images through Apple's Photos picker, wrote all 18 evidence files and
three signature PNGs into the app's durable Documents storage, and ended at
`WORKFLOW COMPLETE`. The maintained Maestro contract and evidence are documented
in `docs/mobile/phase-4/DRIVER_GOLDEN_PATH.md`.

This does not close the formal exit gate. A live migration-status query found
all prior migrations applied and only
`20260726230000_mobile_driver_workflow` pending. Production authentication was
not used for the QA artifact. The paired iPhone 14 Pro Max is visible to Xcode,
but its measured state is Developer Mode disabled, DDI services unavailable,
and developer tunnel unavailable. A real staging driver, real API/database
records, physical camera capture, and physical permission, VoiceOver, and
haptic checks remain required.

### Workflow

1. Authenticate.
2. Receive assignment.
3. Review load and stops.
4. Acknowledge or accept.
5. Navigate to pickup.
6. Mark arrival.
7. Scan or validate VIN.
8. Complete pickup inspection.
9. Record damage.
10. Capture required evidence.
11. Obtain signature.
12. Generate eBOL.
13. Update transit status.
14. Complete delivery inspection.
15. Capture POD.
16. Confirm completion and earnings.

### Backend requirements

- Explicit load and inspection state machines
- Server-enforced transition permissions
- Server-enforced required photo angles and evidence
- Tenant and driver authorization
- Idempotent commands
- Auditable timestamps, location, actor, and device metadata
- No production fallback to demo content

### Exit gate

A real staging driver completes a real load on a physical iPhone. The server
rejects skipped steps, insufficient evidence, unauthorized access, and invalid
transitions.

## Phase 5 — Make offline operation trustworthy

Offline is a data-integrity system, not merely a banner.

### Status

**Staging exactly-once evidence complete as of 2026-08-05; only the
physical-iPhone journey remains.** The durable SQLite outbox, evidence
manifest, stable mutation identities, ordered synchronization, retry
scheduling, authentication-session recovery, and user-visible queue states are
implemented. A signed iOS Simulator Release passes offline completion,
termination and relaunch, interrupted synchronization, lost-acknowledgement
replay, token refresh, same-session authentication blocking, and a visible
durable-store failure that leaves no fabricated success or orphan file.

The staging half of the exit gate passed 38/38 on 2026-08-05: a Neon branch of
the production database (all migrations verified applied) served by the
production build under the `rls_app` RLS role, driven end to end — the full
eight-command driver journey with one ledger row per request id, duplicate
photo/damage/signature/workflow/feedback replays converging on one row each,
visible 409 collisions for reused ids with different payloads, three
lost-acknowledgement variants (including a socket destroyed at the moment the
server responded) all converging on exactly one record, and token-expiry
recovery that completed the queued mutation ids without loss or duplication.
The run also CAUGHT a production-live defect: every advisory-lock call site
500'd against a real database (`$queryRaw` cannot deserialize the lock
function's `void` return on the driver-adapter stack), live in prod since
2026-07-29 and invisible to every mocked test. Fixed via
`src/lib/advisory-lock.ts` + a source-scan regression pin. Evidence and the
rerunnable proof runner are recorded in
`docs/mobile/phase-5/OFFLINE_INTEGRITY_CONTRACT.md` and
`scripts/phase5-staging-proof.mjs`.

The phase remains open only for the full airplane-mode/camera journey on a
physical iPhone (`docs/mobile/phase-5/PHYSICAL_DEVICE_GATE.md`), which
requires the advisory-lock fix deployed to production and Developer Mode
enabled on the paired device.

### Work

- Durable local database
- Transactional command outbox
- Durable evidence manifest
- Resumable and independently retryable uploads
- Idempotency keys
- Explicit conflict-resolution rules
- Authentication-expiry recovery
- Visible queued, syncing, failed, and completed states
- Safe termination and relaunch during every stage
- Storage-pressure and partially uploaded evidence handling

### Failure testing

- Lose connectivity during inspection.
- Terminate during upload.
- Relaunch while offline.
- Expire the token before synchronization.
- Succeed at upload but fail acknowledgement.
- Deliver duplicate commands.
- Deny camera or location permission.
- Exhaust available storage.

### Exit gate

A driver can complete an inspection in airplane mode, terminate the app,
relaunch, reconnect, and produce exactly one correct server record with no lost
or duplicated evidence.

## Phase 6 — Build real operations workflows

### Status

**COMPLETE as of 2026-07-31.** The native operations surface includes
production-backed dispatch/roster, assignment/reassignment, explicit
availability, durable scoped messaging, structured exceptions, consent-bound
location check-ins, notification deep links, and merged activity history. The
implementation contract and release constraints are tracked in
`docs/mobile/phase-6/OPERATIONS_WORKFLOW_CONTRACT.md`.

The production migrations and API are deployed, and the owner ran and confirmed
the disconnect/reconnect convergence gate on a physical iPhone against
production. Remote push delivery still requires a paid Apple Developer account;
the personal-team build uses polling and deep links, so the gate passed on
polling — that is legitimate for this contract but is not evidence that push
works.

### Work

- Dispatch board
- Assignment and reassignment
- Driver availability
- Live load status
- Delay and exception management
- ETA and consent-based location tracking
- Team management
- Real messaging
- Notification deep links
- Escalations and audit history

Operations screens will support operational decisions rather than swap role
labels on driver screens.

### Exit gate

A dispatcher assigns a real load on one device, the driver receives and processes
it on another, and both clients converge on the same state through failures and
reconnection.

## Phase 7 — Complete finance and settlement

### Status

**Shipped and visible as of 2026-07-31.** All five finance slices are deployed
and the Money tab is no longer hidden. Tab visibility and screen access both
derive from `moneyAccessForRole` in `src/navigation/role-navigation.ts`, and
that rule mirrors the server's `mobileCapabilitiesForRole` exactly, pinned by
tests — so a role can never see a tab it cannot use, or hold access it cannot
reach.

What each role actually reaches today:

- **Driver** (tab: Pay) — their own latest finalized/paid statement, the
  settlement detail behind it, expense submission from the earnings screen, and
  the COD field report from the load detail of a COD load.
- **Owner, administrator, accountant** (tab: Money / Billing) — org receivables,
  per-load finance detail, mark-paid, expense decisions, and the COD report view.
- **Dispatcher, read-only** — no money tab. The route still renders an honest
  "not available for your role" card if reached by deep link, and every finance
  API refuses them server-side.

**Gap closed (2026-08-05) — expense and COD entry points shipped.** The driver
earnings screen now carries an Expenses action to `/finance/expenses`, the
office money screen carries the matching Expense-claims action for the
approvers, and the load detail of a COD load offers Report COD to
`/finance/[loadId]/cod` for the roles the server's GET admits
(`canReportCodForRole` mirrors `cod.report` / `money.manage` / `money.view`,
pinned by a cross-package test). The expenses screen also gained the submit
form itself — before this, `submitExpense` had NO caller anywhere, so no one
could file a claim from any UI. The form is drawn only when the server's list
response says `canSubmit` (the `expenses.submit` capability); POST re-checks
the same capability, and the flag is mutation-tested on both sides. Adversarial
review hardened the slice: the list refetches on FAILED submits too (a lost
response otherwise tells the driver "not recorded" while the claim exists), a
409-burned requestId rotates with an actionable message, day strings route
through `toDayStringUTC`, and the server bounds `incurredOn` to a real
calendar day within [today − 730d, today + 1d].

Unhiding was gated on the Phase 6 exit gate passing, which it did on 2026-07-31.
The contract and remaining scope are tracked in
`docs/mobile/phase-7/FINANCE_SETTLEMENT_CONTRACT.md`. COD confirmation stays
reduced in scope: what shipped is the driver's field attestation of cash
collected, which writes no `SettlementLine` and moves no money.

### Work

- Driver settlements
- Invoicing
- COD handling
- Expenses and reimbursements
- Receivables
- Payment state
- Adjustments and disputes
- Documents and exports
- Accounting integration boundaries

All amounts remain integer cents and use the repository's settlement source of
truth.

### Exit gate

A completed load produces a traceable invoice and settlement. Every displayed
amount reconciles to server records, and every financial action is authorized and
audited.

## Phase 8 — Production hardening

### Device quality

- Physical-device camera testing
- Background and foreground lifecycle
- Notifications
- Location permissions and tracking
- Maps and navigation handoff
- File sharing, printing, and document delivery
- Haptic behavior
- Supported iPhone and iOS matrix

### Engineering quality

- Crash and error reporting
- Correlated client/API logs
- Upload telemetry
- Performance budgets
- Battery and network consumption
- Secure credential storage
- Tenant-isolation tests
- Privacy manifests and permission explanations
- Accessibility audit

### Exit gate

Critical screens perform smoothly on the oldest supported device, all primary
workflows work with VoiceOver and Dynamic Type, and security boundaries are
enforced server-side.

## Phase 9 — Field validation and release

### Work

- Unit tests for state machines, money, authorization, and synchronization
- API contract and integration tests
- Maestro regression journeys
- Physical-device adversarial matrix
- Internal TestFlight
- Controlled driver and dispatcher pilot
- Support, rollback, feature-flag, and incident procedures
- App Store production preparation

### Final release gate

The application is not production-grade until it completes at least 50
consecutive real pilot loads with:

- Zero lost inspection evidence
- Zero duplicated completion records
- Zero navigation traps
- Zero fixture-backed production screens
- Zero dead primary controls
- Zero unresolved critical authorization defects
- Successful offline recovery
- Verified invoice and settlement reconciliation

## Required execution order

1. Measure and document the running application.
2. Produce the role/workflow and navigation architecture.
3. Design four complete, original mobile screens.
4. Obtain explicit visual-direction approval.
5. Build the new mobile system from those approved screens.
6. Implement the real driver journey end to end.
7. Expand only after that journey survives physical-device and offline testing.

This is a phased product rebuild, not a cosmetic redesign. A later phase may not
be used to bypass an unmet earlier phase gate.
