import type { MobilePalette } from './foundation';

/**
 * Soft containers whose fill and ink ALWAYS agree.
 *
 * Seven independent call sites paired the Electric Blue container
 * (`actionSoft`) with amber or green content — the token comments forbid it
 * and no rule enforced it. This is the rule: a container is asked for by TONE
 * and answers with a matched {fill, ink, glyph} triple, so a soft fill can
 * never disagree with what sits on it. `action` is the only tone whose fill is
 * the blue container, and it is only for action-coloured content (a selected
 * segment, an action glyph). Everything else takes its own family.
 */
export type ContainerTone =
  | 'action'
  | 'warning'
  | 'danger'
  | 'success'
  | 'info'
  | 'neutral';

export interface ContainerColors {
  fill: string;
  ink: string;
  glyph: string;
}

export function containerFor(
  palette: MobilePalette,
  tone: ContainerTone
): ContainerColors {
  switch (tone) {
    case 'action':
      return { fill: palette.actionSoft, ink: palette.actionInk, glyph: palette.action };
    case 'warning':
      return { fill: palette.warningSoft, ink: palette.warningInk, glyph: palette.warning };
    case 'danger':
      return { fill: palette.dangerSoft, ink: palette.dangerInk, glyph: palette.danger };
    case 'success':
      return { fill: palette.successSoft, ink: palette.successInk, glyph: palette.success };
    case 'info':
      return { fill: palette.infoSoft, ink: palette.infoInk, glyph: palette.info };
    case 'neutral':
      return { fill: palette.surfaceMuted, ink: palette.muted, glyph: palette.muted };
  }
}

/**
 * ANDROID ONLY fallback for `StatusBar.currentHeight`, which is typed
 * `number | undefined` and is genuinely undefined on some early-mount /
 * split-screen paths. 24dp is Android's own default status-bar height.
 */
export const ANDROID_STATUS_BAR_FALLBACK = 24;

export interface ScreenTopInsetInput {
  /** `Platform.OS` — passed in so the rule itself stays pure and testable. */
  platformOS: string;
  /** `useSafeAreaInsets().top`. */
  safeAreaTop: number;
  /** `StatusBar.currentHeight` (Android only; undefined everywhere else). */
  androidStatusBarHeight?: number | null;
  /**
   * True when a NATIVE header is drawn above this screen. A native header
   * already positions the screen's content below the status bar, so adding
   * our own inset there would double-pad every pushed screen.
   */
  hasNativeHeader: boolean;
}

/**
 * How far a scroll container must start below the top of the window.
 *
 * FIXED (slop wave A1): `FieldScreen` padded for Android's status bar only
 * (`Platform.OS === 'android' ? StatusBar.currentHeight : 0`) and trusted
 * `contentInsetAdjustmentBehavior="automatic"` on iOS. That behaviour keys off
 * a native navigation bar; a tab screen rendered with `headerShown={false}`
 * has none, so iOS inherited NOTHING and the content scrolled straight under
 * the clock — measured on `driver__today-scrolled__light.png`, where the
 * status bar sits on top of the driver's one primary button label, and on
 * `owner__more-scrolled__light.png`. `operations-screen.tsx` had already hit
 * this (its M-02 comment) and hand-rolled the same arithmetic for its
 * FlashList; this is that rule, lifted to one place.
 *
 * A padding alone only MOVES the content — scrolled content still passes
 * under the clock — so every caller pairs this with a canvas-coloured scrim
 * of the same height drawn ABOVE the scroll content.
 */
export function screenTopInset({
  androidStatusBarHeight,
  hasNativeHeader,
  platformOS,
  safeAreaTop,
}: ScreenTopInsetInput): number {
  if (hasNativeHeader) return 0;
  const raw =
    platformOS === 'android'
      ? (androidStatusBarHeight ?? ANDROID_STATUS_BAR_FALLBACK)
      : safeAreaTop;
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}
