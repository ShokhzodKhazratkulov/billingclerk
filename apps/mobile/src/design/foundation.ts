import { useColorScheme, type TextStyle } from 'react-native';

import { HAULSPAN_BRAND_TOKENS } from './generated/brand-tokens';

/**
 * Haulspan Mobile owns this semantic contract.
 *
 * Every colour role below is derived from the generated Kinetic Capacity token
 * source (`design-tokens/haulspan.tokens.json`). Screens consume these roles;
 * they never reference raw brand colours — `foundation.test.ts` enforces that.
 *
 * Platform semantics are intentionally NOT replaced: native navigation,
 * system typography, Dynamic Type, spacing rhythm, and touch targets are
 * unchanged by the brand rollout.
 */
const light = HAULSPAN_BRAND_TOKENS.light;
const dark = HAULSPAN_BRAND_TOKENS.dark;

export type MobilePalette = {
  scheme: 'light' | 'dark';
  canvas: string;
  surface: string;
  surfaceMuted: string;
  surfaceElevated: string;
  ink: string;
  muted: string;
  faint: string;
  inverseInk: string;
  line: string;
  inputLine: string;
  instrument: string;
  instrumentDeep: string;
  instrumentMuted: string;
  instrumentDeepMuted: string;
  instrumentInk: string;
  instrumentLine: string;
  routeInstrument: string;
  routeInstrumentMuted: string;
  routeInstrumentInk: string;
  mediaChrome: string;
  mediaScrim: string;
  onMedia: string;
  /**
   * Primary brand action. Electric Blue on light surfaces, lifted Electric
   * Blue on dark surfaces. THE LAW (owner-locked 2026-08-16): this is the ONLY
   * hue permitted to signal an action. Never used to communicate success,
   * workflow status, ground tint, or decoration.
   */
  action: string;
  actionPressed: string;
  actionSoft: string;
  actionInk: string;
  onAction: string;
  /** Primary action drawn on a Midnight instrument/camera chassis, any scheme. */
  instrumentAction: string;
  onInstrumentAction: string;
  /**
   * Primary action drawn on the route instrument. The value is chosen by the
   * surface it sits on, not by the colour scheme — and both surfaces are dark
   * now (Midnight in light mode, the carbon-elevated step in dark), so both
   * schemes draw the lifted Electric Blue with ink text.
   */
  routeInstrumentAction: string;
  onRouteInstrumentAction: string;
  /**
   * Fill for a SELECTED segment/chip sitting directly on the app canvas.
   *
   * Selection must come FORWARD of the unselected chips in both schemes, and
   * it must be ACHROMATIC — solid Ink on light, light ink on dark — so the
   * Electric Blue signal keeps its monopoly on "action". A fixed fill can't
   * work: light's strongest selection (Ink) would sink below the unselected
   * chips on the dark canvas, so each scheme takes its own strongest
   * achromatic tone.
   */
  selectedChip: string;
  onSelectedChip: string;
  success: string;
  successSoft: string;
  successInk: string;
  warning: string;
  warningSoft: string;
  warningInk: string;
  danger: string;
  dangerSoft: string;
  dangerInk: string;
  info: string;
  infoSoft: string;
  infoInk: string;
  /**
   * The fixed, abstract four-slot brand mark. This is BRAND artwork and is
   * deliberately distinct from capacity visualisation, which is data-driven.
   */
  markSlotOne: string;
  markSlotTwo: string;
  markSlotThree: string;
  markSlotFour: string;
  /** Data-driven capacity visualisation. Never a fixed nine-slot artwork. */
  capacityAssigned: string;
  capacityAvailable: string;
  capacityUnknown: string;
  capacityOverLimit: string;
};

export const mobileLightPalette = {
  scheme: 'light',
  canvas: light.semantic.color.surface.canvas,
  surface: light.semantic.color.surface.raised,
  surfaceMuted: light.foundation.color.sunken,
  surfaceElevated: light.semantic.color.surface.elevated,
  ink: light.semantic.color.text.primary,
  muted: light.semantic.color.text.secondary,
  // The neutral ramp provides two text tones (Ink, InkMuted). The third tone
  // collapses to InkMuted so tertiary meta text still clears 4.5:1.
  faint: light.semantic.color.text.secondary,
  inverseInk: light.foundation.color.white,
  line: light.semantic.color.border.subtle,
  inputLine: light.semantic.color.border.strong,
  instrument: light.foundation.color.midnightRaised,
  instrumentDeep: light.foundation.color.midnight,
  instrumentMuted: light.foundation.color.darkTextMuted,
  instrumentDeepMuted: light.foundation.color.darkTextMuted,
  instrumentInk: light.foundation.color.white,
  instrumentLine: 'rgba(198, 212, 220, 0.35)',
  routeInstrument: light.foundation.color.midnight,
  routeInstrumentMuted: light.foundation.color.darkTextMuted,
  routeInstrumentInk: light.foundation.color.white,
  mediaChrome: light.foundation.color.midnight,
  mediaScrim: 'rgba(11, 18, 32, 0.62)',
  onMedia: light.foundation.color.white,
  action: light.semantic.color.action.primary,
  actionPressed: light.semantic.color.action.primaryActive,
  actionSoft: light.foundation.color.actionBlueSoft,
  actionInk: light.semantic.color.action.primary,
  onAction: light.semantic.color.text.onAction,
  // The instrument is Midnight in both schemes, so the action drawn on it is
  // always the lifted (dark-surface) Electric Blue with ink text.
  instrumentAction: light.foundation.color.darkActionBlue,
  onInstrumentAction: light.foundation.color.ink,
  routeInstrumentAction: light.foundation.color.darkActionBlue,
  onRouteInstrumentAction: light.foundation.color.ink,
  // Light canvas: solid Ink is the strongest available selection.
  selectedChip: light.foundation.color.ink,
  onSelectedChip: light.foundation.color.white,
  success: light.semantic.color.feedback.success.base,
  successSoft: light.semantic.color.feedback.success.container,
  successInk: light.semantic.color.feedback.success.base,
  warning: light.semantic.color.feedback.warning.base,
  warningSoft: light.semantic.color.feedback.warning.container,
  warningInk: light.semantic.color.feedback.warning.base,
  danger: light.semantic.color.feedback.danger.base,
  dangerSoft: light.semantic.color.feedback.danger.container,
  dangerInk: light.semantic.color.feedback.danger.base,
  info: light.semantic.color.feedback.info.base,
  infoSoft: light.semantic.color.feedback.info.container,
  infoInk: light.semantic.color.feedback.info.base,
  markSlotOne: light.component.color.mark.slotOne,
  markSlotTwo: light.component.color.mark.slotTwo,
  markSlotThree: light.component.color.mark.slotThree,
  markSlotFour: light.component.color.mark.slotFour,
  capacityAssigned: light.domain.color.capacity.assigned,
  capacityAvailable: light.domain.color.capacity.available,
  capacityUnknown: light.domain.color.capacity.unknown,
  capacityOverLimit: light.domain.color.capacity.overLimit,
} as const satisfies MobilePalette;

export const mobileDarkPalette = {
  scheme: 'dark',
  canvas: dark.semantic.color.surface.canvas,
  surface: dark.semantic.color.surface.raised,
  // The quiet control fill needs its OWN step in dark: aliasing it to the
  // canvas made borderless chips literally invisible (1.00:1 — the Opus
  // review's finding 1). carbonControl is the perceptible control tone.
  surfaceMuted: dark.foundation.color.carbonControl,
  surfaceElevated: dark.semantic.color.surface.elevated,
  ink: dark.semantic.color.text.primary,
  muted: dark.semantic.color.text.secondary,
  faint: dark.semantic.color.text.secondary,
  inverseInk: dark.foundation.color.carbon,
  line: dark.semantic.color.border.subtle,
  inputLine: dark.semantic.color.border.strong,
  // The instrument keeps its navy iron in dark — Midnight tones read as the
  // hero surface against the neutral carbon ladder, not as another card.
  instrument: dark.foundation.color.midnightRaised,
  instrumentDeep: dark.foundation.color.midnight,
  instrumentMuted: dark.foundation.color.darkTextMuted,
  instrumentDeepMuted: dark.foundation.color.darkTextMuted,
  instrumentInk: dark.foundation.color.white,
  instrumentLine: 'rgba(198, 212, 220, 0.35)',
  // Dark route instrument is the top of the carbon ladder — NEVER white. The
  // previous inverted-to-white card was the single brightest object in dark
  // mode and defeated the point of the scheme.
  routeInstrument: dark.foundation.color.carbonElevated,
  routeInstrumentMuted: dark.foundation.color.darkTextMuted,
  routeInstrumentInk: dark.foundation.color.darkText,
  mediaChrome: dark.foundation.color.midnight,
  mediaScrim: 'rgba(11, 18, 32, 0.72)',
  onMedia: dark.foundation.color.white,
  action: dark.semantic.color.action.primary,
  actionPressed: dark.semantic.color.action.primaryActive,
  actionSoft: dark.foundation.color.darkActionBlueSoft,
  actionInk: dark.semantic.color.action.primary,
  onAction: dark.semantic.color.text.onAction,
  instrumentAction: dark.foundation.color.darkActionBlue,
  onInstrumentAction: dark.foundation.color.carbon,
  routeInstrumentAction: dark.foundation.color.darkActionBlue,
  onRouteInstrumentAction: dark.foundation.color.carbon,
  // Dark canvas: selection comes forward as a light ink chip — strong and
  // achromatic, so the blue signal keeps its monopoly on "action".
  selectedChip: dark.foundation.color.darkText,
  onSelectedChip: dark.foundation.color.carbon,
  success: dark.semantic.color.feedback.success.base,
  successSoft: dark.semantic.color.feedback.success.container,
  successInk: dark.semantic.color.feedback.success.base,
  warning: dark.semantic.color.feedback.warning.base,
  warningSoft: dark.semantic.color.feedback.warning.container,
  warningInk: dark.semantic.color.feedback.warning.base,
  danger: dark.semantic.color.feedback.danger.base,
  dangerSoft: dark.semantic.color.feedback.danger.container,
  dangerInk: dark.semantic.color.feedback.danger.base,
  info: dark.semantic.color.feedback.info.base,
  infoSoft: dark.semantic.color.feedback.info.container,
  infoInk: dark.semantic.color.feedback.info.base,
  markSlotOne: dark.component.color.mark.slotOne,
  markSlotTwo: dark.component.color.mark.slotTwo,
  markSlotThree: dark.component.color.mark.slotThree,
  markSlotFour: dark.component.color.mark.slotFour,
  capacityAssigned: dark.domain.color.capacity.assigned,
  capacityAvailable: dark.domain.color.capacity.available,
  capacityUnknown: dark.domain.color.capacity.unknown,
  capacityOverLimit: dark.domain.color.capacity.overLimit,
} as const satisfies MobilePalette;

export const mobileSpacing = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  7: 28,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
} as const;

/**
 * Shape law (Electric Blue Slice D, owner-locked 2026-08-16; radius diet
 * closed 2026-08-18): exactly THREE radii exist — cards are 20, controls/
 * inputs are 14, pills are round. The spec once said "input 12"; `control`
 * shipped at 14 and every layout/contrast gate on the app was tuned against
 * that value, so 14 stands here pending a design-panel pixel review. The
 * former `compact` (10), `alert` (=control) and `instrument` (=card) members
 * were aliases/near-duplicates that have all been migrated to `control`/
 * `card` at their call sites and are deleted — `radius-guard.test.ts`
 * enforces the three-member shape going forward.
 */
export const mobileRadius = {
  control: 14,
  card: 20,
  pill: 999,
} as const;

export const mobileLayout = {
  screenGutter: 18,
  compactScreenGutter: 14,
  sectionGap: 26,
  minimumTouchTarget: 44,
  androidMinimumTouchTarget: 48,
  primaryControlHeight: 52,
  bottomClearance: 124,
} as const;

/**
 * The text scale at which a row of FIXED-WIDTH controls has to stack.
 *
 * MEASURED on the iPhone 17 Simulator, 2026-09-08, by driving the "Mark
 * vehicle condition" footer at four Settings sizes and reading the `Done`
 * button's frame with `idb ui describe-all` (the screen is 402pt wide):
 *
 * | content size | `Done` frame, pre-fix | on screen? |
 * | --- | --- | --- |
 * | `large` (default) | x=313 w=73 -> 386 | yes, exactly |
 * | `extra-large` | x=349 w=77 -> 426 | NO, 24pt past the edge |
 * | `extra-extra-large` | (stacks at 1.2) | - |
 * | `extra-extra-extra-large` | x=399 w=85 -> 484 | NO, a 3pt inert sliver |
 *
 * So this row fits at the DEFAULT text size and at no other, and the number
 * that expresses it is "anything larger than default", not a guess at how much
 * larger. iOS's own scales are L 1.0, XL ~1.12, XXL ~1.24, XXXL ~1.35; 1.05
 * sits above the first and below the second.
 *
 * The literal this replaced was `fontScale >= 1.4`, which no Settings size
 * reaches before the ACCESSIBILITY sizes — so XL, XXL and XXXL all rendered a
 * row that had already run off the phone, with no layout change to catch it
 * (`R3-regressions.md`, R3-2).
 *
 * This is NOT `accessibilityLayout` (`ACCESSIBILITY_LAYOUT_SCALE`, AX1 and up). That
 * threshold governs a much larger change of shape — single-column grids,
 * four-line details. This one only says a row of controls may no longer share
 * one line.
 */
export const LARGE_TEXT_STACK_SCALE = 1.05;

/**
 * The text scale at which a screen adopts its ACCESSIBILITY layout — the
 * `accessibilityLayout` flag every screen derives and hands to its rows:
 * single-column grids, stacked identity headers, four-line details, a
 * full-width segmented control instead of a right-aligned one.
 *
 * MEASURED on the iPhone 17 Simulator, 2026-09-08, by reading the rendered
 * HEIGHT of uncapped text (`maxFontSizeMultiplier` 1.8) on the same screen at
 * each Settings size with `idb ui describe-all`:
 *
 * | content size | "Tuesday, September 8" height | implied scale |
 * | --- | --- | --- |
 * | `large` (default) | 15.7 | 1.00 |
 * | `extra-extra-extra-large` | 21.0 | ~1.34 |
 * | `accessibility-medium` (AX1) | 28.0 | ~1.78 |
 *
 * The gap between the largest NON-accessibility size (~1.35) and the first
 * accessibility size (~1.78) is why the two literals this constant replaced —
 * a hard 1.6 on twenty screens and a hard 1.4 on two stop screens and on
 * `InstrumentLabel` — behaved IDENTICALLY on iOS: no Settings
 * size lands between them. Naming the boundary is what stops a third literal
 * from being invented, and `font-scale-threshold.guard.test.ts` fails the
 * build on any bare number in a `fontScale >=` comparison.
 *
 * ANDROID IS NOT THIS BAND. Android 14+ Settings offers 100/115/130/150/180/
 * 200% and reports `fontScale` 1.5 for the 150% step (Android 13 and earlier
 * stop at 1.3), so one Android size lands INSIDE the iOS gap. At 1.6 that size
 * keeps the non-accessibility shape everywhere — unmeasured on this project's
 * emulator as of 2026-09-08. The Android gate of the next wave decides whether
 * 150% belongs on the accessibility side; if it does, lowering this constant
 * to 1.5 moves it there and changes nothing on iOS.
 *
 * It is NOT `LARGE_TEXT_STACK_SCALE` above: that one says "a row of
 * fixed-width controls may no longer share one line" and fires one step above
 * the default; this one changes the shape of a whole screen.
 */
export const ACCESSIBILITY_LAYOUT_SCALE = 1.6;

/**
 * Type scale. Deliberately carries NO `lineHeight`.
 *
 * React Native scales `fontSize` with the device text size but leaves a literal
 * `lineHeight` untouched, so any pair of the two inverts at large text: the
 * glyphs grow past the fixed line box and start overlapping and clipping. At
 * the largest accessibility size that made the owner's next-decision card
 * unreadable — the title, the route and the "Open" action label were all cut
 * off, and section headings collided with their trailing meta.
 *
 * Leaving it out lets the platform derive the line box from the scaled size.
 * Cap growth with `maxFontSizeMultiplier` on the Text instead; never reach for a
 * fixed lineHeight to do it.
 *
 * Canonical scale (Electric Blue Slice D, owner-locked 2026-08-16). Fifteen
 * roles, no more — a 40th distinct style object is a scale fork, not a new
 * role; `typography-guard.test.ts` fails the build on one. `overline` is the
 * ONLY role permitted `textTransform: 'uppercase'`.
 */
const canonicalTypography = {
  display: { fontSize: 30, fontWeight: '800', letterSpacing: -0.8 },
  heroValue: {
    fontSize: 34,
    fontWeight: '800',
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
  },
  titleLarge: { fontSize: 24, fontWeight: '700' },
  title: { fontSize: 20, fontWeight: '700' },
  sectionTitle: { fontSize: 18, fontWeight: '700', letterSpacing: -0.25 },
  rowTitle: { fontSize: 17, fontWeight: '600' },
  cardTitle: { fontSize: 16, fontWeight: '600' },
  body: { fontSize: 15, fontWeight: '400' },
  bodyStrong: { fontSize: 15, fontWeight: '600' },
  label: { fontSize: 13, fontWeight: '600' },
  meta: { fontSize: 13, fontWeight: '500' },
  overline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  micro: { fontSize: 11, fontWeight: '500' },
  numeric: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  microNumeric: { fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
} as const satisfies Record<string, TextStyle>;

export const mobileTypography = {
  ...canonicalTypography,
  // MIGRATION ALIASES — screens migrate to canonical names in the screen
  // sweeps, then these are deleted. Every alias below is the SAME object
  // reference as its canonical target (not a copy), so a call site using the
  // old name renders byte-identical to one already migrated —
  // `typography-guard.test.ts` asserts the reference equality directly.
  screenTitle: canonicalTypography.display,
  heroTitle: canonicalTypography.display,
  bigMoney: canonicalTypography.heroValue,
  statNumber: canonicalTypography.numeric,
  tinyNumber: canonicalTypography.microNumeric,
  gateTitle: canonicalTypography.titleLarge,
  heavyTitle: canonicalTypography.title,
  cardHeading: canonicalTypography.cardTitle,
  subtitleBold: canonicalTypography.cardTitle,
  bodyPlain: canonicalTypography.body,
  gateBody: canonicalTypography.body,
  fieldText: canonicalTypography.body,
  bodyEmphasis: canonicalTypography.bodyStrong,
  caption: canonicalTypography.meta,
  cardDetail: canonicalTypography.meta,
  detail: canonicalTypography.label,
  detailStrong: canonicalTypography.label,
  strongDetail: canonicalTypography.label,
  labelStrong: canonicalTypography.label,
  labelBold: canonicalTypography.label,
  labelBase: canonicalTypography.label,
  buttonLabelStrong: canonicalTypography.bodyStrong,
  instrumentLabel: canonicalTypography.overline,
  microLabel: canonicalTypography.overline,
  tinyLabel: canonicalTypography.overline,
  badgeText: canonicalTypography.micro,
  microDetail: canonicalTypography.micro,
  microStrong: canonicalTypography.micro,
  microPlain: canonicalTypography.micro,
} as const satisfies Record<string, TextStyle>;

export const mobileMotion = {
  duration: {
    immediate: 90,
    control: 160,
    transition: 240,
  },
  pressedOpacity: 0.78,
  // `FieldPressable` (mobile-components.tsx) is the SOLE consumer of this —
  // it is the press-depth scale, not a general-purpose animation token.
  pressedScale: 0.98,
} as const;

/**
 * Shadows are ONLY for elements floating above the canvas — the tab bar,
 * sheets, FABs. Cards stay flat fills; giving a card a shadow contradicts the
 * tonal-surface law and reads as visual noise, not depth.
 */
export const mobileShadow = {
  floating: {
    shadowColor: '#0B1220',
    shadowOpacity: 0.08,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  sheet: {
    shadowColor: '#0B1220',
    shadowOpacity: 0.12,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: -4 },
    elevation: 10,
  },
} as const;

export const mobileHaptics = {
  selection: 'selection',
  confirmation: 'success',
  caution: 'warning',
  rejection: 'error',
} as const;

export function useMobilePalette(): MobilePalette {
  return useColorScheme() === 'dark' ? mobileDarkPalette : mobileLightPalette;
}
