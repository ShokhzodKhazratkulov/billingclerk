import { describe, expect, it, vi } from 'vitest';
import { HAULSPAN_BRAND_TOKENS } from './generated/brand-tokens';
import { mobileDarkPalette, mobileLightPalette } from './foundation';

// `foundation.ts` imports `useColorScheme` from 'react-native' at module
// scope for `useMobilePalette()`, which this file never calls — but the
// import still has to resolve. Mocked here (not a React import of our own)
// to keep this suite on plain node, matching every other test that pulls
// from `./foundation` (see foundation.test.ts, kinetic-capacity.test.ts).
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

/**
 * WCAG 2.x contrast gate.
 *
 * This is the ONLY test that is allowed to fail loudly on a real palette
 * regression: every pair below is asserted against the WCAG 2.x relative
 * luminance formula, at the WCAG-defined minimum for its role (4.5:1 for
 * text, 3:1 for large text / UI component boundaries / graphical objects).
 *
 * Failures ARE the deliverable. Do not raise or lower a `min` to make a row
 * pass — a red row here means the palette (or the role assignment in
 * `foundation.ts`) needs to change, not this file.
 */

type Channel = { r: number; g: number; b: number };

function parseHex(hex: string): Channel {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw new Error(`Expected #RRGGBB, got ${hex}`);
  const value = match[1];
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}

function parseRgba(color: string): { channel: Channel; alpha: number } {
  const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
    color.trim()
  );
  if (rgbaMatch) {
    return {
      channel: {
        r: Number.parseFloat(rgbaMatch[1]),
        g: Number.parseFloat(rgbaMatch[2]),
        b: Number.parseFloat(rgbaMatch[3]),
      },
      alpha: rgbaMatch[4] === undefined ? 1 : Number.parseFloat(rgbaMatch[4]),
    };
  }
  return { channel: parseHex(color), alpha: 1 };
}

/**
 * Alpha-composite `foreground` (hex or rgba(...)) over `backdrop` (hex),
 * returning an opaque #RRGGBB result. A plain opaque hex foreground passes
 * through unchanged.
 */
function compositeOverBackdrop(foreground: string, backdropHex: string): Channel {
  const { channel: fg, alpha } = parseRgba(foreground);
  if (alpha >= 1) return fg;
  const bg = parseHex(backdropHex);
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function relativeLuminance({ r, g, b }: Channel): number {
  const linear = [r, g, b]
    .map((value) => value / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/**
 * WCAG 2.x contrast ratio between two colours, each either an opaque
 * #RRGGBB hex string or an rgba(...) string composited over `backdropHex`
 * (default white — irrelevant for opaque inputs).
 */
function contrastRatio(a: string, b: string, backdropHex = '#FFFFFF'): number {
  const lumA = relativeLuminance(compositeOverBackdrop(a, backdropHex));
  const lumB = relativeLuminance(compositeOverBackdrop(b, backdropHex));
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

type Row = { label: string; fg: string; bg: string; min: number; backdrop?: string };

// A mid-tone photo backdrop, per the slice spec, for compositing the media
// scrim before measuring `onMedia` against it.
const MID_PHOTO_BACKDROP = '#777777';

function rows(scheme: 'light' | 'dark'): Row[] {
  const palette = scheme === 'light' ? mobileLightPalette : mobileDarkPalette;
  const domain = HAULSPAN_BRAND_TOKENS[scheme].domain.color;

  return [
    // --- TEXT ≥ 4.5:1 ---
    { label: 'ink on canvas', fg: palette.ink, bg: palette.canvas, min: 4.5 },
    { label: 'ink on surface', fg: palette.ink, bg: palette.surface, min: 4.5 },
    { label: 'ink on surfaceMuted', fg: palette.ink, bg: palette.surfaceMuted, min: 4.5 },
    { label: 'ink on surfaceElevated', fg: palette.ink, bg: palette.surfaceElevated, min: 4.5 },
    { label: 'muted on canvas', fg: palette.muted, bg: palette.canvas, min: 4.5 },
    { label: 'muted on surface', fg: palette.muted, bg: palette.surface, min: 4.5 },
    { label: 'onAction on action', fg: palette.onAction, bg: palette.action, min: 4.5 },
    {
      label: 'onSelectedChip on selectedChip',
      fg: palette.onSelectedChip,
      bg: palette.selectedChip,
      min: 4.5,
    },
    {
      label: 'instrumentInk on instrument',
      fg: palette.instrumentInk,
      bg: palette.instrument,
      min: 4.5,
    },
    {
      // S13: also the fill/text pair for conversation-screen's own-message
      // bubble. It used to fill with `ink` (a TEXT role that flips to
      // near-white under true-dark re-derivation) and draw `action` for the
      // author label — ~2.45:1 in light mode, and the whole bubble inverted
      // to light-on-light in dark mode (this pair caught it at 1.1:1 before
      // the fix). Fixed to reuse this already-covered instrument pairing.
      label: 'instrumentInk on instrumentDeep',
      fg: palette.instrumentInk,
      bg: palette.instrumentDeep,
      min: 4.5,
    },
    {
      label: 'routeInstrumentInk on routeInstrument',
      fg: palette.routeInstrumentInk,
      bg: palette.routeInstrument,
      min: 4.5,
    },
    {
      label: 'onInstrumentAction on instrumentAction',
      fg: palette.onInstrumentAction,
      bg: palette.instrumentAction,
      min: 4.5,
    },
    {
      label: 'onRouteInstrumentAction on routeInstrumentAction',
      fg: palette.onRouteInstrumentAction,
      bg: palette.routeInstrumentAction,
      min: 4.5,
    },
    // ADDED 2026-08-18 (color-contract phase 2, mobile CTA slice): SignalCard's
    // new 'primary' tone (load-finance-screen, cod-report-screen,
    // expenses-screen primary CTAs) draws actionInk text on an actionSoft
    // fill — the same text-on-fill shape as successInk/warningInk/dangerInk
    // below, previously unmeasured because the tone didn't exist.
    { label: 'actionInk on actionSoft', fg: palette.actionInk, bg: palette.actionSoft, min: 4.5 },
    // SignalAction paints a 42pt icon chip in `palette.accent` and tints the
    // glyph with `inverseInk` (signal-card.tsx). On the primary tone that is a
    // white glyph on Electric Blue in light, carbon on the on-dark tint in
    // dark, and it now ships on six retry affordances (owner ruling
    // 2026-08-18) that were amber before. It is a graphical object, so 3:1.
    // Nothing measured this pair until the retries moved onto it.
    { label: 'inverseInk glyph on action chip', fg: palette.inverseInk, bg: palette.action, min: 3 },
    { label: 'successInk on successSoft', fg: palette.successInk, bg: palette.successSoft, min: 4.5 },
    { label: 'warningInk on warningSoft', fg: palette.warningInk, bg: palette.warningSoft, min: 4.5 },
    { label: 'dangerInk on dangerSoft', fg: palette.dangerInk, bg: palette.dangerSoft, min: 4.5 },
    // info was NEUTRALIZED (2026-08-17 color-contract phase 1): infoInk now
    // resolves to inkMuted/darkTextMuted and infoSoft to the same quiet
    // sunken/carbonControl fill FieldAlert's other neutral surfaces use. This
    // row still measures the real resolved pair, so it keeps proving text
    // legibility rather than becoming a no-op once info stopped being blue.
    { label: 'infoInk on infoSoft', fg: palette.infoInk, bg: palette.infoSoft, min: 4.5 },
    {
      label: 'onMedia over mediaScrim on photo backdrop',
      fg: palette.onMedia,
      bg: palette.mediaScrim,
      min: 4.5,
      backdrop: MID_PHOTO_BACKDROP,
    },

    // --- UI ≥ 3:1 ---
    { label: 'inputLine on surface', fg: palette.inputLine, bg: palette.surface, min: 3 },
    { label: 'inputLine on canvas', fg: palette.inputLine, bg: palette.canvas, min: 3 },
    { label: 'action on canvas', fg: palette.action, bg: palette.canvas, min: 3 },
    { label: 'action on surface', fg: palette.action, bg: palette.surface, min: 3 },
    { label: 'selectedChip vs surface', fg: palette.selectedChip, bg: palette.surface, min: 3 },
    // The instrument action BAR is a non-text graphical object drawn on the
    // Midnight chassis, so it needs its own 3:1 row against that chassis. The
    // existing 'onInstrumentAction on instrumentAction' row only proves the
    // LABEL reads on the fill; it stays green even if the fill itself goes
    // invisible against the chassis behind it. 2026-08-17 color contract: the
    // remap moved this pair and nothing measured it.
    { label: 'instrumentAction on instrument', fg: palette.instrumentAction, bg: palette.instrument, min: 3 },
    { label: 'routeInstrumentAction on routeInstrument', fg: palette.routeInstrumentAction, bg: palette.routeInstrument, min: 3 },
    // These four (success/warning/danger/info) are also the STATUS DOT
    // colors now (2026-08-17 color-contract phase 1: StatusIndicator's dot
    // is the default appearance, not the pill) — a dot is a small graphical
    // object, so the same 3:1 UI floor these rows already enforce against
    // `surface` is the correct bar for it. No separate dot row needed: same
    // fg, same bg, same threshold as the existing pill-ink accent check.
    { label: 'success on surface', fg: palette.success, bg: palette.surface, min: 3 },
    { label: 'warning on surface', fg: palette.warning, bg: palette.surface, min: 3 },
    { label: 'danger on surface', fg: palette.danger, bg: palette.surface, min: 3 },
    // info was NEUTRALIZED (foundation.color.info now aliases inkMuted /
    // darkTextMuted + sunken / carbonControl — a container shape, not a
    // brand hue). This row still measures the real resolved value, so it
    // keeps proving the (now-neutral) info dot/text clears 3:1 against
    // surface rather than being weakened or deleted.
    { label: 'info on surface', fg: palette.info, bg: palette.surface, min: 3 },

    // --- trip/status domain colors as TEXT on surface ≥ 4.5:1 ---
    // ready and in-progress were REMAPPED off the retired teal foundation
    // colors onto the ink-muted family (ready) and ink family (in-progress)
    // — see design-tokens/haulspan.tokens.json. These rows still measure the
    // real resolved value, so a future regression back toward a status hue
    // fails here, not just in the JSON diff.
    {
      label: 'trip.allDelivered on surface',
      fg: domain.trip.allDelivered,
      bg: palette.surface,
      min: 4.5,
    },
    { label: 'trip.cancelled on surface', fg: domain.trip.cancelled, bg: palette.surface, min: 4.5 },
    { label: 'trip.completed on surface', fg: domain.trip.completed, bg: palette.surface, min: 4.5 },
    { label: 'trip.inProgress on surface', fg: domain.trip.inProgress, bg: palette.surface, min: 4.5 },
    { label: 'trip.planning on surface', fg: domain.trip.planning, bg: palette.surface, min: 4.5 },
    { label: 'trip.ready on surface', fg: domain.trip.ready, bg: palette.surface, min: 4.5 },
    { label: 'trip.released on surface', fg: domain.trip.released, bg: palette.surface, min: 4.5 },

    // --- TONAL LADDER DISTINCTNESS ≥ 1.05 ---
    // These rows are NOT a WCAG boundary claim — 1.05:1 is far below any WCAG
    // threshold and says nothing about legibility. This is a DISTINCTNESS
    // floor: it only asserts the ladder step actually EXISTS as a perceptibly
    // different fill from the surface underneath it. A byte-identical (or
    // near-identical) fill/ground pair is the class of bug that shipped as
    // invisible borderless chips in dark mode (Opus review finding 1,
    // surfaceMuted aliased straight to canvas at 1.00:1). Whether the step is
    // PERCEPTUALLY SUFFICIENT (not just non-zero) is judged on-device, not by
    // this arithmetic gate.
    { label: 'surfaceMuted vs canvas (ladder step)', fg: palette.surfaceMuted, bg: palette.canvas, min: 1.05 },
    { label: 'surface vs canvas (ladder step)', fg: palette.surface, bg: palette.canvas, min: 1.05 },
    // Dark-only: surfaceElevated must read as its own step above surface.
    // Light surfaceElevated === surface BY DESIGN — elevation is carried by
    // `mobileShadow`, not by a fill difference — so light is deliberately
    // exempt from this row rather than given a fake distinct fill.
    ...(scheme === 'dark'
      ? [
          {
            label: 'surfaceElevated vs surface (ladder step)',
            fg: palette.surfaceElevated,
            bg: palette.surface,
            min: 1.05,
          },
        ]
      : []),
  ];
}

describe.each(['light', 'dark'] as const)('WCAG contrast gate — %s scheme', (scheme) => {
  it.each(rows(scheme))('$label ≥ $min:1', ({ fg, bg, min, backdrop }) => {
    const ratio = contrastRatio(fg, bg, backdrop);
    expect(
      ratio,
      `${scheme}: ${fg} vs ${bg}${backdrop ? ` (composited over ${backdrop})` : ''} = ${ratio.toFixed(2)}:1, needs ${min}:1`
    ).toBeGreaterThanOrEqual(min);
  });
});
