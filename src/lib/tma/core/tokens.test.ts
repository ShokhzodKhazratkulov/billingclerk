import { describe, expect, it } from "vitest";
import { tmaTokens, type RgbTriplet, type TmaColorTheme } from "./tokens";
import { contrastRatio } from "./theme";

function allColors(theme: TmaColorTheme): RgbTriplet[] {
  return [
    ...Object.values(theme.surface),
    ...Object.values(theme.ink),
    ...Object.values(theme.signal),
    ...Object.values(theme.success),
    ...Object.values(theme.danger),
    ...Object.values(theme.warning),
    theme.outline,
    theme.inputOutline,
  ];
}

describe("Signal Lane TMA tokens", () => {
  it.each(["light", "dark"] as const)(
    "stores valid RGB triplets for the %s theme",
    (scheme) => {
      for (const triplet of allColors(tmaTokens.color[scheme])) {
        expect(triplet).toHaveLength(3);
        for (const channel of triplet) {
          expect(Number.isInteger(channel)).toBe(true);
          expect(channel).toBeGreaterThanOrEqual(0);
          expect(channel).toBeLessThanOrEqual(255);
        }
      }
    }
  );

  it.each(["light", "dark"] as const)(
    "keeps critical %s text pairs at WCAG AA contrast",
    (scheme) => {
      const theme = tmaTokens.color[scheme];
      const pairs: Array<[RgbTriplet, RgbTriplet]> = [
        [theme.ink.primary, theme.surface.canvas],
        [theme.ink.primary, theme.surface.containerLowest],
        [theme.ink.muted, theme.surface.containerLowest],
        [theme.signal.onAction, theme.signal.action],
        [theme.signal.ink, theme.signal.soft],
        [theme.success.ink, theme.success.soft],
        [theme.danger.ink, theme.danger.soft],
        [theme.warning.ink, theme.warning.soft],
      ];

      for (const [foreground, background] of pairs) {
        expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
  );

  it.each(["light", "dark"] as const)(
    "keeps every authored %s surface text role at WCAG AA contrast",
    (scheme) => {
      const theme = tmaTokens.color[scheme];
      for (const ink of [
        theme.ink.primary,
        theme.ink.muted,
        theme.ink.subtle,
      ]) {
        for (const surface of Object.values(theme.surface)) {
          expect(contrastRatio(ink, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  );

  it("pins the prescribed motion language and minimum touch target", () => {
    expect(tmaTokens.motion).toEqual({
      fastMs: 140,
      baseMs: 220,
      easingControlPoints: [0.22, 1, 0.36, 1],
    });
    expect(tmaTokens.layout.touchTargetMin).toBeGreaterThanOrEqual(44);
  });

  it.each(["light", "dark"] as const)(
    "keeps the %s focus color distinguishable from every interactive surface",
    (scheme) => {
      const theme = tmaTokens.color[scheme];
      for (const surface of Object.values(theme.surface)) {
        expect(contrastRatio(theme.signal.action, surface)).toBeGreaterThanOrEqual(3);
      }
    }
  );

  it.each(["light", "dark"] as const)(
    "keeps %s input boundaries distinguishable from every authored surface",
    (scheme) => {
      const theme = tmaTokens.color[scheme];
      for (const surface of Object.values(theme.surface)) {
        expect(
          contrastRatio(theme.inputOutline, surface)
        ).toBeGreaterThanOrEqual(3);
      }
    }
  );

  it.each(["light", "dark"] as const)(
    "keeps signal, success, and danger semantically distinct in %s",
    (scheme) => {
      const theme = tmaTokens.color[scheme];
      expect(theme.signal.action).not.toEqual(theme.success.solid);
      expect(theme.signal.action).not.toEqual(theme.danger.solid);
      expect(theme.success.solid).not.toEqual(theme.danger.solid);
    }
  );
});
