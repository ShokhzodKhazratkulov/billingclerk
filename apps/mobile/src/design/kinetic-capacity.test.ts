import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { HAULSPAN_BRAND_TOKENS } from './generated/brand-tokens';
import { mobileDarkPalette, mobileLayout, mobileLightPalette } from './foundation';

vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

function luminance(hex: string): number {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)
    ?.map((value) => Number.parseInt(value, 16) / 255);
  if (!channels || channels.length !== 3) throw new Error(`Invalid color ${hex}`);
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(first: string, second: string): number {
  const brightest = Math.max(luminance(first), luminance(second));
  const darkest = Math.min(luminance(first), luminance(second));
  return (brightest + 0.05) / (darkest + 0.05);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = `${directory}/${entry}`;
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : /\.(ts|tsx)$/.test(entry)
        ? [path]
        : [];
  });
}

describe('Kinetic Capacity mobile adapter', () => {
  it('derives the brand action role from Electric Blue', () => {
    // Electric Blue on the light canvas, the lifted Electric Blue on Midnight.
    expect(mobileLightPalette.action).toBe('#2952F5');
    expect(mobileDarkPalette.action).toBe('#6E8CFB');
    expect(mobileLightPalette.instrumentAction).toBe('#6E8CFB');
    expect(mobileDarkPalette.instrumentAction).toBe('#6E8CFB');
  });

  it('picks the route-instrument blue for the dark surface it sits on', () => {
    // The route instrument is a dark surface in BOTH schemes: Midnight in
    // light mode, the top of the carbon ladder in dark (never white — a
    // white route card was the single brightest object in dark mode and
    // defeated the point of the scheme). Because both surfaces are dark,
    // both take the same lifted Electric Blue — the value is still chosen
    // by the surface it sits on, not by the colour scheme.
    expect(mobileLightPalette.routeInstrument).toBe('#0B1220');
    expect(mobileLightPalette.routeInstrumentAction).toBe('#6E8CFB');
    expect(mobileDarkPalette.routeInstrument).toBe('#1A1F27');
    expect(mobileDarkPalette.routeInstrumentAction).toBe('#6E8CFB');
  });

  it('keeps every palette value traceable to the generated token source', () => {
    const allowedRgba = new Set([
      'rgba(198, 212, 220, 0.35)',
      'rgba(11, 18, 32, 0.62)',
      'rgba(11, 18, 32, 0.72)',
    ]);
    const collect = (node: unknown, into: Set<string>): Set<string> => {
      if (typeof node === 'string') into.add(node);
      else if (node && typeof node === 'object')
        for (const value of Object.values(node)) collect(value, into);
      return into;
    };
    for (const [palette, mode] of [
      [mobileLightPalette, 'light'],
      [mobileDarkPalette, 'dark'],
    ] as const) {
      const known = collect(HAULSPAN_BRAND_TOKENS[mode], new Set<string>());
      for (const [role, value] of Object.entries(palette)) {
        if (role === 'scheme') continue;
        expect(
          known.has(value) || allowedRgba.has(value),
          `${mode}.${role} = ${value} is not a Kinetic Capacity token`
        ).toBe(true);
      }
    }
  });

  it('keeps brand cyan out of the success and status feedback roles', () => {
    for (const palette of [mobileLightPalette, mobileDarkPalette]) {
      for (const status of [
        palette.success,
        palette.warning,
        palette.danger,
        palette.successSoft,
        palette.warningSoft,
        palette.dangerSoft,
      ]) {
        expect(status).not.toBe(palette.action);
        expect(status).not.toBe(palette.instrumentAction);
      }
    }
  });

  it('meets contrast on primary actions and tertiary meta text', () => {
    for (const palette of [mobileLightPalette, mobileDarkPalette]) {
      expect(contrast(palette.onAction, palette.action)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(palette.onInstrumentAction, palette.instrumentAction)
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(palette.onRouteInstrumentAction, palette.routeInstrumentAction)
      ).toBeGreaterThanOrEqual(4.5);
      // Tertiary meta text must still clear AA against the canvas.
      expect(contrast(palette.faint, palette.canvas)).toBeGreaterThanOrEqual(4.5);
      // Input boundaries are a WCAG non-text contrast surface.
      expect(contrast(palette.inputLine, palette.surface)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the four capacity states visually distinct', () => {
    for (const palette of [mobileLightPalette, mobileDarkPalette]) {
      const states = new Set([
        palette.capacityAssigned,
        palette.capacityAvailable,
        palette.capacityUnknown,
        palette.capacityOverLimit,
      ]);
      expect(states.size).toBe(4);
    }
  });

  it('preserves the approved geometry contract', () => {
    expect(mobileLayout.screenGutter).toBe(18);
    expect(mobileLayout.minimumTouchTarget).toBeGreaterThanOrEqual(44);
    expect(mobileLayout.androidMinimumTouchTarget).toBeGreaterThanOrEqual(48);
    expect(mobileLayout.primaryControlHeight).toBe(52);
  });

  it('never hard-codes a nine-slot capacity strip in executable surfaces', () => {
    const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
    const source = ['app', 'components', 'screens', 'design']
      .flatMap((directory) => sourceFiles(`${sourceRoot}/${directory}`))
      .filter((path) => !path.endsWith('.test.ts'))
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/length:\s*9\b/);
    expect(source).not.toMatch(/NINE_SLOTS|CAPACITY_SLOTS\s*=\s*9/);
  });
});
