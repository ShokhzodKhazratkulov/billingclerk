import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ROLES } from '@/domain/types';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { nativeTabsForRole } from '@/navigation/role-navigation';

/**
 * Source guard for `(tabs)/loads/_layout.tsx` (A15).
 *
 * `.tsx` cannot be rendered in this package's node test environment, and the
 * layout reads `useApp()` for the signed-in role — there is no pure function
 * to call here. What follows pins the property whose violation is silent: a
 * hardcoded `title="Loads"` type-checks, lints clean, and passes every other
 * test in the package while putting the office word on a driver's stack
 * header above a tab that now says "Work".
 *
 * Deliberately NOT colocated under `src/app/`: expo-router's `require.context`
 * scans every file in that tree as a candidate route, so a `.test.ts` file
 * placed there breaks `bundle:ios` with "Unable to resolve module node:fs"
 * even though tsc, lint and vitest all stay green — the same class of
 * bundle-boundary trap C-8 names for client/server imports, one layer over.
 * Measured, not assumed: `bundle:ios` failed with exactly that error the
 * first time this guard lived beside the layout it reads.
 */
const LAYOUT_PATH = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '..',
  'app',
  '(tabs)',
  'loads',
  '_layout.tsx'
);
const LAYOUT = readFileSync(LAYOUT_PATH, 'utf8');
// A guard reads code, not prose — strip comments before matching.
const LAYOUT_CODE = LAYOUT.replace(/\/\*[\s\S]*?\*\//g, '').replace(
  /\/\/.*$/gm,
  ''
);

describe('the Loads tab title — one authority, one word (A15)', () => {
  it('reads ROLE_TAB_LABELS instead of a hardcoded "Loads"', () => {
    expect(LAYOUT_CODE).toMatch(/ROLE_TAB_LABELS\[profile\.role\]\.loads/);
    expect(LAYOUT_CODE).not.toMatch(/title=["']Loads["']/);
  });

  it("TabStack's title equals the tab bar's own label, for every role", () => {
    // Both the layout (guarded above) and `nativeTabsForRole` read the same
    // `ROLE_TAB_LABELS[role].loads` value, so proving they agree here proves
    // the stack header and the tab never disagree about the word — the exact
    // defect `money`'s header/tab split used to have.
    for (const role of APP_ROLES) {
      expect(ROLE_TAB_LABELS[role].loads).toBe(
        nativeTabsForRole(role).loads.label
      );
    }
  });
});
