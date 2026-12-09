import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  LARGE_TEXT_STACK_SCALE,
} from './foundation';

// `foundation.ts` reaches for `useColorScheme`, and react-native's own source
// is Flow-typed (`import typeof`), which Vite's parser cannot read. Every
// other suite that imports the tokens mocks the module for the same reason.
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

/**
 * The Dynamic Type DEAD BAND (XXXL sweep, 2026-09-08).
 *
 * iOS Settings text sizes measure `fontScale` L 1.00, XL ~1.12, XXL ~1.24,
 * XXXL ~1.34, and then jump to ~1.78 at the first ACCESSIBILITY size
 * (measured on the iPhone 17 Simulator by reading rendered text heights with
 * `idb ui describe-all`; the table lives on each constant in `foundation.ts`).
 *
 * Every layout switch in this app is therefore one of exactly two decisions:
 *  - `LARGE_TEXT_STACK_SCALE` — "this row of fixed-width controls may no
 *    longer share one line", true for every size above the default;
 *  - `ACCESSIBILITY_LAYOUT_SCALE` — "this screen adopts its accessibility
 *    shape", true from AX1 up.
 *
 * A hand-picked number in between is invisible: `fontScale >= 1.4` reads like
 * "at large text" and fires for NOBODY who has not turned on the
 * accessibility sizes, which is exactly how the condition footer shipped a
 * `Done` button 82pt off the right edge at XXXL (R3-2). So the rule this
 * guard enforces is a property, not a list of today's call sites (C-62): a
 * `fontScale` comparison names one of the two measured constants, or it does
 * not exist.
 *
 * Comments are stripped before matching — a guard that can match its own
 * explanation protects nothing.
 */

const MOBILE_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '..',
  '..'
);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/** Every tracked hand-authored source file under `src` (never its tests). */
function sourceFiles(): string[] {
  return execFileSync('git', ['ls-files', 'src'], {
    cwd: MOBILE_ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    // `git ls-files` reads the INDEX, and a file deleted in the working tree
    // but not yet staged is still listed there. The guard's subject is the
    // source that exists, so a path the tree no longer has is skipped rather
    // than crashing the whole suite on ENOENT.
    .filter((file) => existsSync(path.join(MOBILE_ROOT, file)))
    .sort();
}

const COMPARISON = new RegExp(
  'fontScale\\s*(?:>=|>|<=|<|===|!==)\\s*([A-Za-z0-9_.]+)',
  'g'
);

const USE = new RegExp('fontScale\\s*>=', '');
/** A named constant, not a number: `SCREAMING_SNAKE`, optionally namespaced. */
const NAMED_CONSTANT = new RegExp('^[A-Z][A-Z0-9_]*$', '');
const SHARED = ['ACCESSIBILITY_LAYOUT_SCALE', 'LARGE_TEXT_STACK_SCALE'];

describe('fontScale thresholds', () => {
  it('are named constants everywhere, never a bare number', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const stripped = stripComments(
        readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
      );
      for (const match of stripped.matchAll(COMPARISON)) {
        if (!NAMED_CONSTANT.test(match[1])) {
          offenders.push(`${file}: fontScale compared with ${match[1]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('are the two SHARED constants at almost every call site', () => {
    const bySymbol = new Map<string, number>();
    let callSites = 0;
    for (const file of sourceFiles()) {
      const stripped = stripComments(
        readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
      );
      if (!USE.test(stripped)) continue;
      for (const match of stripped.matchAll(COMPARISON)) {
        callSites += 1;
        bySymbol.set(match[1], (bySymbol.get(match[1]) ?? 0) + 1);
      }
    }
    // The sweep found 24 of them; a NEW screen that invents its own private
    // threshold constant would pass the first test and fail this one.
    expect(callSites).toBeGreaterThan(20);
    for (const shared of SHARED) {
      expect(bySymbol.get(shared) ?? 0).toBeGreaterThan(0);
    }
    const privateThresholds = [...bySymbol.keys()].filter(
      (symbol) => !SHARED.includes(symbol)
    );
    // `DETAIL_LINE_GROWTH_SCALE` (action-row) is the ONE local threshold on
    // the tree, and it carries its own measurement. Two would be a scale fork.
    expect(privateThresholds).toEqual(['DETAIL_LINE_GROWTH_SCALE']);
  });

  it('sit on the measured sides of the band', () => {
    // Above the default size, so XL/XXL/XXXL take the stacked row...
    expect(LARGE_TEXT_STACK_SCALE).toBeGreaterThan(1);
    expect(LARGE_TEXT_STACK_SCALE).toBeLessThanOrEqual(1.11);
    // ...and below AX1 (~1.78) but above XXXL (~1.34), so the accessibility
    // shape is what the accessibility sizes get and nothing else.
    expect(ACCESSIBILITY_LAYOUT_SCALE).toBeGreaterThan(1.35);
    expect(ACCESSIBILITY_LAYOUT_SCALE).toBeLessThan(1.78);
  });
});
