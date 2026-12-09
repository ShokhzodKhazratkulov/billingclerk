import { describe, expect, it } from 'vitest';
import {
  keyboardSafeBottomPadding,
  reportedKeyboardHeight,
} from './keyboard-safe-contract';

describe('reportedKeyboardHeight', () => {
  it('discards the keyboard height on Android — adjustResize already resized the window', () => {
    expect(reportedKeyboardHeight('android', 335)).toBe(0);
  });

  it('passes the measured height through on iOS', () => {
    expect(reportedKeyboardHeight('ios', 335)).toBe(335);
  });

  it('treats an unrecognized platform string the same as iOS (pass through)', () => {
    // The signature accepts `string` alongside the two known literals so a
    // future RN platform (web, macos, windows) is not silently zeroed the
    // way Android deliberately is — Android is the exception, not the rule.
    expect(reportedKeyboardHeight('web', 200)).toBe(200);
  });

  it('reports 0 for Android at any height, including 0', () => {
    expect(reportedKeyboardHeight('android', 0)).toBe(0);
  });

  // Falsification: a version that ignores the platform and always passes
  // the height through (the Android double-padding bug this function
  // exists to prevent) must fail the Android test above.
  it('falsifies an implementation that ignores the platform', () => {
    const alwaysPassThrough = (_os: string, endHeight: number) => endHeight;
    expect(alwaysPassThrough('android', 335)).not.toBe(
      reportedKeyboardHeight('android', 335)
    );
  });
});

describe('keyboardSafeBottomPadding', () => {
  it('rests on the safe-area inset when the keyboard is hidden', () => {
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 0, insetsBottom: 34 })
    ).toBe(34);
  });

  it('is zero at rest with no safe-area inset and no tab bar', () => {
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 0, insetsBottom: 0 })
    ).toBe(0);
  });

  it('pads by the keyboard height once it exceeds the resting inset', () => {
    // The wave-6 reproduction: iPhone 17 Simulator, keyboard 335pt tall,
    // safe-area bottom inset 34pt. The composer must clear the whole
    // keyboard, not just the resting home-indicator gap.
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 335, insetsBottom: 34 })
    ).toBe(335);
  });

  it('never pads LESS than the resting inset, even with a tiny keyboard height', () => {
    // Defends against a keyboard event reporting a height smaller than the
    // safe area during a mid-animation frame — the composer must never dip
    // BELOW its resting position.
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 10, insetsBottom: 34 })
    ).toBe(34);
  });

  it('prefers the tab-bar height over the safe-area inset when a tab bar is visible', () => {
    // A visible NativeTabs bar already extends the home-indicator inset
    // into its own background (a 83pt bar on an iPhone with a 34pt home
    // indicator), so the two must not stack.
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 0, insetsBottom: 34, tabBarHeight: 83 })
    ).toBe(83);
  });

  it('the keyboard still dominates a visible tab bar once it opens', () => {
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 335, insetsBottom: 34, tabBarHeight: 83 })
    ).toBe(335);
  });

  it('treats a negative or non-finite keyboard height as hidden', () => {
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: -5, insetsBottom: 34 })
    ).toBe(34);
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: Number.NaN, insetsBottom: 34 })
    ).toBe(34);
  });

  it('treats a negative or non-finite inset as zero rather than throwing', () => {
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 0, insetsBottom: -12 })
    ).toBe(0);
  });

  it('defaults tabBarHeight to 0 when omitted', () => {
    expect(
      keyboardSafeBottomPadding({ keyboardHeight: 0, insetsBottom: 20 })
    ).toBe(
      keyboardSafeBottomPadding({ keyboardHeight: 0, insetsBottom: 20, tabBarHeight: 0 })
    );
  });

  // Falsification: a naive `keyboard - resting` (the shape of the bug this
  // module replaces — KeyboardAvoidingView's own relative-frame subtraction)
  // would UNDER-pad by the resting amount. Pin the correct (non-subtracted)
  // value so an edit back toward that shape fails this test.
  it('falsifies a subtraction-based implementation', () => {
    const padding = keyboardSafeBottomPadding({ keyboardHeight: 335, insetsBottom: 34 });
    expect(padding).not.toBe(335 - 34);
    expect(padding).toBe(335);
  });
});
