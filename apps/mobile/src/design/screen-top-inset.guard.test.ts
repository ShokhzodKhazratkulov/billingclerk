import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Slop wave A1 — the status-bar inset has ONE owner.
 *
 * `FieldScreen` (`field-screen.tsx`) pads by `screenTopInset`
 * (`containers.ts`) and paints a canvas scrim of the same height. Before
 * that, `FieldScreen` padded for Android only and every screen that needed
 * the iOS case hand-rolled its own arithmetic — `operations-screen.tsx`
 * carries the original M-02 fix, `team-screen.tsx` copied only the Android
 * half. Two copies of a layout rule is how one of them silently drifts
 * (ENGINEERING_STANDARDS: no logic duplicated across files), so this guard
 * pins the copies that exist and refuses a new one.
 *
 * A guard reads CODE, not prose: comments are stripped before matching, so a
 * comment explaining the rule can neither trip nor satisfy it.
 */

const MOBILE_SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/** `useSafeAreaInsets(` and `StatusBar.currentHeight` — the two ways a screen re-derives the inset. */
const HAND_ROLLED = /useSafeAreaInsets\s*\(|StatusBar\s*\.\s*currentHeight/;

const scanned = walk(path.join(MOBILE_SRC, 'screens')).map((absolute) => ({
  relative: path.relative(MOBILE_SRC, absolute).split(path.sep).join('/'),
  stripped: stripComments(readFileSync(absolute, 'utf8')),
}));

/**
 * MEASURED on the tree, and this list may only SHRINK. Every entry is a
 * screen that cannot route through `FieldScreen`:
 *
 * - `operations-screen.tsx` — a FlashList tab root (not a ScrollView), the
 *   original M-02 fix: `insets.top + screenGutter` plus a canvas mask.
 * - `team-screen.tsx` — also a FlashList tab root; today it pads for the
 *   ANDROID status bar only, which is the same half-fix A1 removed from
 *   `FieldScreen`. Owned by the screen sweep, not by this package.
 * - `guided-inspection-camera-screen.tsx` — a full-bleed camera chassis that
 *   deliberately draws INTO the safe area (its rail takes the insets as a
 *   prop, so it is not an offender); the release-source digest also pins this
 *   file, so it is not editable here at all.
 */
const HAND_ROLLED_ALLOWLIST = new Set([
  'screens/operations-screen.tsx',
  'screens/team-screen.tsx',
  'screens/guided-inspection-camera-screen.tsx',
]);

describe('the status-bar inset is not re-derived per screen', () => {
  it('no screen outside the measured allowlist hand-rolls the top inset', () => {
    const offenders = scanned
      .filter((file) => HAND_ROLLED.test(file.stripped))
      .map((file) => file.relative)
      .filter((relative) => !HAND_ROLLED_ALLOWLIST.has(relative));
    expect(offenders).toEqual([]);
  });

  it('every allowlisted screen still hand-rolls it — prune the entry once it stops', () => {
    const byPath = new Map(scanned.map((file) => [file.relative, file]));
    const stale = [...HAND_ROLLED_ALLOWLIST].filter((relative) => {
      const file = byPath.get(relative);
      return !file || !HAND_ROLLED.test(file.stripped);
    });
    expect(stale).toEqual([]);
  });
});

describe('FieldScreen keeps both halves of the A1 fix', () => {
  const fieldScreen = stripComments(
    readFileSync(path.join(MOBILE_SRC, 'design/field-screen.tsx'), 'utf8')
  );

  it('derives its top padding from screenTopInset, not a local Platform branch', () => {
    expect(fieldScreen).toMatch(/screenTopInset\s*\(/);
    // The Android-only branch this replaced. Its return is what padded the
    // content, so its absence is the property, not the presence of a comment.
    expect(fieldScreen).not.toMatch(/Platform\.OS === 'android' \? \(StatusBar/);
  });

  it('paints a canvas scrim of the inset height above the scroll content', () => {
    // Padding alone only moves the first row; scrolled content still passes
    // under the clock without an opaque strip drawn over it.
    expect(fieldScreen).toMatch(/statusBarMask/);
    expect(fieldScreen).toMatch(/statusBarMask:\s*\{\s*position:\s*'absolute'/);
    expect(fieldScreen).toMatch(/height:\s*topInset,\s*backgroundColor:\s*palette\.canvas/);
  });
});
