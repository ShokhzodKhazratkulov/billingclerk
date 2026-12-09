# Phase 2 Screen Direction Log

## Rule

Phase 2 first proved an original direction through four complete, working
screens. It was then reopened after live review showed that non-driver Today
and More still belonged to the old product visually. It does not extract a
reusable design system. Screen-local choices remain provisional until every
current executable surface survives live data, edge states, dark mode, narrow
widths, Dynamic Type, and cross-tab transitions.

## Direction under test

> A precise field instrument for serious transport work: fast to scan, calm
> under pressure, readable outdoors, and unmistakably native to iPhone.

The current TMA-derived pastel dashboard is not the foundation. The working
direction uses:

- A warm mineral canvas instead of a generic blue-gray application shell.
- A near-black-green instrument surface for the next irreversible task.
- Safety orange only for the immediate action and exception emphasis.
- Tabular numbers and compact operational language.
- Native SF Symbols and native tab/stack behavior.
- Information ordered by the driver’s next decision, not by generic KPI cards.

These are observations from the first screen, not shared tokens.

## Screen 1 — Driver Today

Status: implemented and live-verified; not yet Phase 2-approved in isolation.

The screen now exposes:

- Current duty state.
- The actual next pickup or delivery, derived from inspection progress.
- Load number, address, vehicle, due date, and one primary Open action.
- The remaining route queue in execution order.
- COD at the load row where collection risk matters.
- Assigned pay, COD collection, and remaining-load facts from scoped load data.
- Empty-route and live-data-unavailable states.

Evidence:

- `phase-2-driver-today.yaml` passes on the signed iOS 26.5 arm64 Release build.
- `phase-2-driver-today-dynamic-type.yaml` traverses the screen at
  `accessibility-extra-extra-extra-large`, including the next task, route queue,
  and vertically collapsed numeric facts.
- The first maximum-size run reproduced the existing display-type failure; the
  approved test build now caps only display scaling and switches the composition
  to stacked header, action, queue, and fact layouts. Body text continues to
  scale.

## Screen 2 — Loads

Status: implemented and live-verified; not yet Phase 2-approved in isolation.

The generic card feed is replaced by an operational queue with:

- Search across load, VIN, city, customer, and driver.
- Active, at-risk, delivered, and all filters with scoped counts.
- Flat route rows that expose status, promised date, vehicle, driver, COD, and
  role-appropriate money without recomputing settlement values.
- Live-data error, query-empty, and filter-empty states.
- Reflowing route and metadata composition at maximum Dynamic Type.

Evidence:

- `phase-2-loads.yaml` passes search, filtering, empty state, and return-to-active
  behavior on the signed Release build.
- `phase-2-loads-dynamic-type.yaml` traverses the queue at
  `accessibility-extra-extra-extra-large`.
- The maximum-size run exposed an oversized decorative row number. It was
  removed and the Release traversal passed again.

## Screen 3 — Load details

Status: implemented and live-verified; not yet Phase 2-approved in isolation.

The detail view now exposes:

- Native stack Back navigation and canonical deep-link-safe fallback behavior.
- Load identity, vehicle, VIN, customer, and operational status.
- Pickup and delivery evidence state, address, date, and real Call/Apple Maps
  actions.
- A prominent inspection action only for roles already permitted to inspect.
- Handoff notes, driver settlement or company financials, and COD collection in
  context.
- A scoped/unavailable load state with a safe return to Loads.

Evidence:

- `phase-2-load-detail.yaml` passes the queue-to-detail journey, contact and
  navigation affordances, inspection action, notes, and financials.
- `phase-2-load-detail-dynamic-type.yaml` traverses the complete screen at
  `accessibility-extra-extra-extra-large`.
- Native Back remains visible at standard and maximum Dynamic Type.
- Large-width visual review caught the raw `PickupSigned` API enum in secondary
  copy. The shared screen-local status formatter now paints `Pickup Signed`,
  confirmed again in the final Dark Mode capture.

## Screen 4 — Vehicle inspection

Status: implemented and live-verified; not yet Phase 2-approved in isolation.

The former generic inspection form is replaced by one field-evidence workflow:

- A four-step Photos → Damage → Review → Sign progression with explicit
  completion state and direct step navigation.
- An eight-photo evidence plan: odometer, left, front, right, rear, top, keys, and VIN.
- Real camera/system Photos entry points; Simulator explicitly states that
  camera hardware is unavailable instead of fabricating evidence.
- Durable-before-upload language, saved/queued/synced state, retry action, and
  upload feedback from the existing local evidence repository.
- Damage marking, evidence review, missing-photo warning, consignee identity,
  signature capture, legal handoff copy, and persistent Back/Finish actions.
- Native Close that returns to the load without discarding saved evidence.

Evidence:

- `phase-2-inspection.yaml` passes entry, native Close availability, photo
  planning, Simulator camera limitation, real Photos affordance, damage
  marking, evidence review, sign fields, signature surface, and settled
  sign-step rendering on the signed Release build.
- `phase-2-inspection-dynamic-type.yaml` traverses the workflow at
  `accessibility-extra-extra-extra-large`.
- Maximum Dynamic Type exposed a footer that remained semantic but stopped
  painting after deep scroll. Accessibility sizes now place the action footer
  in normal flow; standard sizes retain the persistent field-action bar.
- The client still does not prove server enforcement of all eight evidence slots.
  Physical camera capture and the real-backend completion path remain Phase 4
  gates, not claims made by this visual-direction phase.

## Screen 5 — Role-based Today / Overview

Status: implemented and live-verified across Owner, Administrator, Dispatcher,
Accountant, and Read-only; not yet Phase 2-approved.

The legacy generic dashboard is replaced by a role-aware operating overview:

- Organization, user, and current-role identity use the same hierarchy as
  Driver Today.
- One near-black-green focus instrument presents the actual next load decision.
- Operational and financial metrics retain their role-specific values without
  recomputing settlement truth.
- A flat watch list exposes scoped load state, route, vehicle, and exception.
- Read-only receives a view-oriented focus label and no inspection mutation
  affordance.
- Maximum Dynamic Type collapses metrics to one column and stacks the primary
  action instead of shrinking task content.

Evidence:

- `phase-2-screen-identity.yaml` passes all six roles and proves that each
  non-driver Today/Overview surface retains the same identity.
- Accountant assertions prove that `Ready to invoice` and integer-cent-derived
  financial values remain present in the new composition.
- `phase-2-screen-identity-dynamic-type.yaml` traverses focus, metrics, and the
  watch list at `accessibility-extra-extra-extra-large`.

## Screen 6 — More and role preview

Status: implemented and live-verified; not yet Phase 2-approved.

The legacy blue profile card and role chips are replaced by:

- The same organization eyebrow and screen-title hierarchy used elsewhere.
- A field-instrument session panel for user, role context, email, tenant scope,
  and demo/security state.
- Full-width accessible role rows with explicit selected state and role-purpose
  descriptions.
- App metadata rows that recompose vertically at accessibility text sizes.
- A production-only sign-out action rather than an inactive control.

Evidence:

- The six-role identity and navigation contracts switch roles by explicit
  accessible name and confirm the role-specific Today/Overview destination.
- `phase-2-screen-identity-viewport.yaml` passes after a deeply scrolled sibling
  tab on compact, standard, and large iPhones.
- Maximum Dynamic Type paints Product, Release, Workspace, and the footer fully
  above the persistent native tab bar.
- Live review found and fixed the metadata split (`D-2026-0726-13`) and a
  cross-tab Fabric paint failure in the organization eyebrow
  (`D-2026-0726-14`).

## Screen 7 — Native shell and entry/recovery states

Status: implemented; shell live-verified, production authentication not
live-authenticated in the demo Release build.

- Native tabs and stack chrome now use the mineral/action palette instead of
  the legacy blue selection color.
- Today/Overview and More own their useful screen headings, eliminating empty
  compact native bars while detail and inspection preserve native Back/Close.
- Sign-in, launch loading, and workspace-error states use the same typography,
  field mark, the `action` color role, and status language. (There is no
  `safety` role in `MobilePalette`; Kinetic Capacity replaced the earlier
  safety-orange treatment with `action` — Operational Cyan / Bright Cyan.)
- Unsupported Money and Team placeholders remain hidden; visual alignment does
  not misrepresent them as completed products.

## Cross-screen review

Status: simulator technical review complete; explicit approval pending.

Validated on the signed iOS 26.5 arm64 Release build:

- Compact: iPhone SE (3rd generation).
- Standard: iPhone 17.
- Large: iPhone 17 Pro Max.
- Light and Dark appearances across the original four workflows plus the
  expanded role-based Today/Overview, More, and native shell.
- Standard and `accessibility-extra-extra-extra-large` Dynamic Type.
- The actual iOS Reduce Motion switch enabled in Settings, followed by a
  passing tabs → role remount → load detail → inspection → Close journey.
- The hardened six-role native-navigation contract after restoring normal
  motion.
- Persistent three-destination tabs, native Back/Close, and screen-local
  controls with 44-point-or-larger minimum heights.
- Accessibility labels and traversal order through the XCTest accessibility
  tree. A manual physical-device VoiceOver gesture/rotor pass is still required
  before production readiness is claimed.

Defects found and fixed by this review:

- Maximum Dynamic Type could hide the painted inspection footer after a deep
  scroll (`D-2026-0726-10`).
- Compact-width scrolling could minimize the tab bar and strand primary
  destinations (`D-2026-0726-11`).
- Raw inspection status leaked as `PickupSigned`
  (`D-2026-0726-12`).
- Maximum Dynamic Type split `Workspace` mid-word in More metadata
  (`D-2026-0726-13`).
- A deeply scrolled sibling tab could make More's organization eyebrow stop
  painting on the compact iPhone (`D-2026-0726-14`).

## Approval gate

**Approved by the user on 2026-07-26.** Phase 3 extraction may proceed from the
complete current-executable-surface direction.
Approval authorizes extraction of semantic tokens and purpose-specific reusable
components; it does not waive the physical-device, real-backend, offline, or
server-enforcement gates in later phases.
