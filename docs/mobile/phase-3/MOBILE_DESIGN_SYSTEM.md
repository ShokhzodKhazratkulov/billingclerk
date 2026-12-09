# Billing Clerk Mobile Design System

Status: **Implementation complete; physical-device exit evidence pending**

This system is extracted from the explicitly approved Phase 2 iPhone screens.
It is not a port of the TMA/web system and it is not permission to redesign
those screens during extraction.

## Product identity

> A precise field instrument for serious transport work: fast to scan, calm
> under pressure, readable outdoors, and unmistakably native to iPhone.

The visual language uses a warm mineral canvas, quiet paper-like surfaces,
near-black-green instrument panels, Operational Cyan for field emphasis, SF
Symbols, tabular operational numbers, native tabs, and native stacks.

## Foundation contract

The source of truth is
`apps/mobile/src/design/foundation.ts`.

### Color roles

- `canvas`, `surface`, `surfaceMuted`, and `surfaceElevated` define hierarchy.
- `ink`, `muted`, and `faint` define text hierarchy.
- `instrument` and `instrumentDeep` are high-contrast operational surfaces.
- `routeInstrument` preserves the approved Driver Today day/night treatment.
- `action` marks the field signal and primary emphasis — Operational Cyan on
  light surfaces, Bright Cyan on dark. There is no `safety` color role;
  Kinetic Capacity replaced the earlier safety-orange treatment with `action`.
- `success`, `warning`, `danger`, and `info` are operational states; each owns a
  solid, soft, and readable ink role.
- `line` and `inputLine` separate content without decorative elevation.

Every critical normal-text pair is tested at WCAG AA contrast in Light and Dark
appearances.

### Layout, shape, type, motion, and haptics

- Spacing follows a four-point base rhythm.
- Screen gutters are 18 points and minimum targets are 44 points.
- Continuous iOS curves are used for new controls and containers.
- Type roles are limited to overline, screen title, section title, body, meta,
  and tabular numeric hierarchy.
- Motion exposes immediate, control, and transition durations plus approved
  pressed feedback. Shared duration resolution removes nonessential duration
  when Reduced Motion is enabled.
- Haptic intent is semantic: selection, confirmation, caution, and rejection.
  Reduced Motion suppresses nonessential haptic feedback.

## Public component contract

The foundation layer in `apps/mobile/src/design/mobile-components.tsx` contains:

- `FieldScreen`
- `ScreenIdentityHeader`
- `FieldAlert`
- `SectionHeader`
- `InstrumentLabel`
- `StatusIndicator`
- `MoneyDisplay`
- `FieldAction`

Operational contracts:

- `LoadVehicleRow`
- `StopTimeline`
- `MoneyDisplay`
- `StatusIndicator`

Inspection and legal-evidence contracts:

- `EvidenceGrid`
- `CameraEvidenceCapture`
- `DamageAnnotation`
- `DamageTypePicker`
- `SignatureField`
- `StoredSignature`
- `SyncStatusBanner`

Input and system-interaction contracts:

- `FieldTextInput`
- `ChoiceChipGroup`
- `FieldFormSheet`
- `confirmDestructiveAction`
- `triggerFieldHaptic`
- `motionDuration`

These primitives exist because complete approved surfaces proved the
responsibility, or because the primitive owns an important semantic boundary
such as integer-cent money, durable evidence status, a 44-point action, native
modal presentation, or destructive confirmation.

All executable surfaces import the public contract from `@/design`.
`@/design/theme` no longer exists. Foundation tests recursively reject TMA
token imports, legacy-facade imports, and raw visual color literals in app,
component, inspection, and screen code.

## Gallery and regression contract

The demo-only `billingclerk://design-system` route demonstrates:

- all five status tones;
- the field-instrument panel;
- money including zero and unavailable states;
- offline, queued/info, and blocked/error alerts;
- primary, secondary, destructive, and disabled actions;
- load/vehicle queue rows and pickup/delivery stop timelines;
- empty, local-only, uploading, synced, and failed evidence;
- editable and locked damage annotation;
- simulator/permission-aware camera capture;
- empty and stored signature states;
- offline, queued, syncing, synced, and failed sync states;
- normal and invalid fields plus multi-select choices;
- a native form sheet and native destructive alert;
- Light/Dark and Dynamic Type behavior through the same runtime primitives.

`phase-3-design-system-gallery.yaml` traverses the full state catalog and
exercises both the native form sheet and destructive confirmation. It records
top, evidence-lifecycle, and action-state visual checkpoints:

- `apps/mobile/phase-3-gallery-top.png`
- `apps/mobile/phase-3-gallery-evidence.png`
- `apps/mobile/phase-3-gallery-actions.png`

## Accessibility contract

- Native scroll inset adjustment is the default.
- Native tabs and native stacks remain the only top-level navigation.
- Controls use `Pressable`, expose roles/states, and remain at least 44 points.
- Important text supports Dynamic Type; dense arrangements collapse at the
  existing accessibility breakpoint.
- Light, Dark, maximum Dynamic Type, Reduce Motion, high contrast, and manual
  VoiceOver remain required Phase 3 evidence.

## Contribution rule

1. Prove a pattern on a complete workflow screen.
2. Confirm it is not a one-off composition.
3. Name the primitive for its product responsibility, not its appearance.
4. Demonstrate default, loading, empty, offline, error, disabled, and destructive
   states when those states apply.
5. Add automated semantic tests and a gallery regression.
6. Migrate consumers without changing approved behavior.

New primitives do not pass the Phase 3 gate merely because their default state
renders.

## Verification — 2026-07-26

- Mobile TypeScript and lint pass.
- Mobile tests pass, including palette structure, critical WCAG AA contrast
  pairs, four-point spacing, minimum targets, reduced-motion behavior, semantic
  haptics, and the no-TMA/no-raw-color executable boundary.
- The signed iOS 26.5 arm64 Release simulator build succeeds with an embedded
  Hermes JavaScript bundle. The production configuration launches to the real
  authentication boundary; a separately signed Release QA artifact enables
  deterministic demo fixtures for gallery and workflow automation.
- An unsigned build was rejected as runnable evidence after live Simulator logs
  proved SecureStore aborted on its missing keychain entitlement. The signed
  artifact now launches before UI automation (`D-2026-0726-15`).
- Loads, load detail/stop timeline, and inspection evidence/damage/review/
  signature journeys pass on the signed Release QA build.
- The Phase 3 gallery passes in Light, Dark, Increase Contrast, and maximum
  Dynamic Type on the standard iPhone simulator.
- The same complete gallery flow passes unchanged on compact and large iPhone
  simulators. Its Light baseline visual checkpoints were manually inspected.
- With the actual Simulator `ReduceMotionEnabled` preference set to `1`, the
  tabs → role remount → load detail → inspection → Close journey passes; the
  preference is restored after the test.
- Mobile TypeScript, zero-warning lint, and all 21 mobile tests pass.
- Repository-wide TypeScript passes; lint has zero errors; the full test suite
  reports 4,841 passed with 14 skipped.

The remaining Phase 3 evidence is external: CoreDevice currently reports the
paired iPhone 14 Pro Max as unavailable with Developer Mode disabled,
`ddiServicesAvailable: false`, and no device tunnel. Physical VoiceOver order,
camera permission denial/recovery, haptic feel, and outdoor-readability
evidence remain unclaimed until that device is made available.
