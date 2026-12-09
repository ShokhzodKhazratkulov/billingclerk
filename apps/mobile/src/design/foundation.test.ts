import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  mobileDarkPalette,
  mobileLayout,
  mobileLightPalette,
  mobileSpacing,
} from './foundation';

vi.mock('react-native', () => ({
  useColorScheme: () => 'light',
}));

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

describe('Billing Clerk Mobile foundation', () => {
  it('keeps the two palettes structurally identical', () => {
    expect(Object.keys(mobileDarkPalette).sort()).toEqual(
      Object.keys(mobileLightPalette).sort()
    );
  });

  it.each([mobileLightPalette, mobileDarkPalette])(
    'keeps critical text pairs at WCAG AA contrast in $scheme mode',
    (palette) => {
      expect(contrast(palette.ink, palette.canvas)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.muted, palette.canvas)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.instrumentInk, palette.instrumentDeep)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.routeInstrumentInk, palette.routeInstrument)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.actionInk, palette.actionSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.successInk, palette.successSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.dangerInk, palette.dangerSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.infoInk, palette.infoSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.onSelectedChip, palette.selectedChip)).toBeGreaterThanOrEqual(4.5);
    }
  );

  it.each([mobileLightPalette, mobileDarkPalette])(
    'keeps a selected chip visibly forward of its unselected neighbours in $scheme mode',
    (palette) => {
      // The bug this guards: the selected chip was a fixed Midnight fill, which
      // reads as the strongest selection on the light canvas but sinks BELOW
      // the unselected surface in dark (#0B1220 on #111D32, about 1.3:1) — the
      // selected PTI section, camera angle and N/A answer all vanished.
      expect(contrast(palette.selectedChip, palette.surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(palette.selectedChip, palette.canvas)).toBeGreaterThanOrEqual(3);
    }
  );

  it('uses a four-point rhythm and minimum 44-point targets', () => {
    expect(Object.values(mobileSpacing).every((value) => value % 4 === 0)).toBe(true);
    expect(mobileLayout.minimumTouchTarget).toBeGreaterThanOrEqual(44);
    expect(mobileLayout.primaryControlHeight).toBeGreaterThanOrEqual(44);
  });

  it('keeps executable mobile surfaces independent from TMA visual tokens and legacy facades', () => {
    const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
    // `providers` is scanned because it renders: the offline banner and the
    // gates live there, and until now nothing policed them at all.
    const executableDirectories = [
      'app',
      'components',
      'inspection',
      'providers',
      'screens',
    ];
    // `design/` is NOT scanned as a directory, and must never be. The scan is
    // recursive, and design/generated/brand-tokens.ts is 160 hex literals by
    // definition while design/foundation.ts holds the four rgba() scrims the
    // palette is built from — so a directory entry here could only ever be
    // disabled, never fixed. The design PRIMITIVES are scanned by file instead,
    // because those are the ones that must consume the adapter rather than a
    // literal.
    const designComponentFiles = sourceFiles(`${sourceRoot}/design/inspection`);
    const source = [
      ...executableDirectories.flatMap((directory) =>
        sourceFiles(`${sourceRoot}/${directory}`)
      ),
      ...designComponentFiles,
    ]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/@\/design\/theme|tmaTokens|@billingclerk\/core\/tokens/);
    expect(source).not.toMatch(/#[0-9a-f]{3,8}|rgba?\(/i);
  });
});
