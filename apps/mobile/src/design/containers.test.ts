import { describe, expect, it, vi } from 'vitest';
import {
  ANDROID_STATUS_BAR_FALLBACK,
  containerFor,
  screenTopInset,
  type ContainerTone,
} from './containers';
import { mobileDarkPalette, mobileLightPalette } from './foundation';

vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

const TONES: ContainerTone[] = ['action', 'warning', 'danger', 'success', 'info', 'neutral'];

describe('containerFor', () => {
  it('never pairs the action container with a status ink', () => {
    for (const palette of [mobileLightPalette, mobileDarkPalette]) {
      for (const tone of TONES) {
        const c = containerFor(palette, tone);
        if (tone === 'action') {
          expect(c.fill).toBe(palette.actionSoft);
          expect(c.ink).toBe(palette.actionInk);
        } else {
          expect(c.fill).not.toBe(palette.actionSoft);
          expect([palette.warningInk, palette.dangerInk, palette.successInk, palette.infoInk, palette.muted]).toContain(c.ink);
        }
      }
    }
  });

  it('answers every tone with a fill, ink and glyph', () => {
    for (const tone of TONES) {
      const c = containerFor(mobileLightPalette, tone);
      expect(c.fill).toMatch(/^(#|rgba?\()/);
      expect(c.ink).toMatch(/^(#|rgba?\()/);
      expect(c.glyph).toMatch(/^(#|rgba?\()/);
    }
  });
});

describe('screenTopInset', () => {
  const IOS_SAFE_AREA_TOP = 59;
  const ANDROID_STATUS_BAR = 28;

  it('iOS, no native header: pads by the safe-area top (the A1 regression)', () => {
    expect(
      screenTopInset({
        platformOS: 'ios',
        safeAreaTop: IOS_SAFE_AREA_TOP,
        hasNativeHeader: false,
      })
    ).toBe(IOS_SAFE_AREA_TOP);
  });

  it('iOS, native header: pads nothing — the header already offsets content', () => {
    expect(
      screenTopInset({
        platformOS: 'ios',
        safeAreaTop: IOS_SAFE_AREA_TOP,
        hasNativeHeader: true,
      })
    ).toBe(0);
  });

  it('Android, no native header: pads by the status-bar height', () => {
    expect(
      screenTopInset({
        platformOS: 'android',
        safeAreaTop: 0,
        androidStatusBarHeight: ANDROID_STATUS_BAR,
        hasNativeHeader: false,
      })
    ).toBe(ANDROID_STATUS_BAR);
  });

  it('Android, native header: pads nothing', () => {
    expect(
      screenTopInset({
        platformOS: 'android',
        safeAreaTop: 0,
        androidStatusBarHeight: ANDROID_STATUS_BAR,
        hasNativeHeader: true,
      })
    ).toBe(0);
  });

  it('Android falls back to 24 when StatusBar.currentHeight is undefined', () => {
    expect(
      screenTopInset({
        platformOS: 'android',
        safeAreaTop: 0,
        hasNativeHeader: false,
      })
    ).toBe(ANDROID_STATUS_BAR_FALLBACK);
  });

  it('never returns a negative or non-finite inset', () => {
    expect(
      screenTopInset({ platformOS: 'ios', safeAreaTop: -12, hasNativeHeader: false })
    ).toBe(0);
    expect(
      screenTopInset({
        platformOS: 'ios',
        safeAreaTop: Number.NaN,
        hasNativeHeader: false,
      })
    ).toBe(0);
  });
});
