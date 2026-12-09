import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/**
 * Guard for the stuck pull-to-refresh spinner (C-69, D-2026-0908-31, Pay
 * tab, iOS 2609.08.2, 2026-09-08).
 *
 * A `RefreshControl`'s `refreshing` prop is gesture-owned: iOS starts the
 * spinner the instant it turns true and does not reliably end it unless
 * that transition rode on the user's own pull. Binding it to a background
 * query flag (`isRefetching`, `isFetching`, `isLoading`, `isPending`,
 * `fetchStatus`) starts the spinner on every background refetch — tab
 * focus, mount with stale data, reconnect — with no pull behind it, and it
 * hangs until the user scrolls by hand. `usePullToRefresh`
 * (`use-pull-to-refresh.ts`) is the one legitimate source of `refreshing`;
 * every screen routes through it.
 *
 * Comments are stripped first — a guard that can match its own explaining
 * comment protects nothing (same lesson as `font-scale-threshold.guard.test.ts`).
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

const BACKGROUND_FLAG =
  /\b(?:isRefetching|isFetching|isLoading|isPending|fetchStatus)\b/;
const REFRESHING_PROP = /refreshing=\{([^}]*)\}/g;
const REFRESH_CONTROL_BLOCK = /<RefreshControl\b[\s\S]*?\/>/g;

describe('RefreshControl.refreshing is gesture-owned, never a query flag', () => {
  it('never binds refreshing={...} to a background query flag anywhere in src', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const stripped = stripComments(
        readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
      );
      for (const match of stripped.matchAll(REFRESHING_PROP)) {
        if (BACKGROUND_FLAG.test(match[1])) {
          offenders.push(`${file}: refreshing={${match[1].trim()}}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every <RefreshControl> in src/screens binds refreshing from the pull-to-refresh hook', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles().filter((f) =>
      f.startsWith('src/screens/')
    )) {
      const stripped = stripComments(
        readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
      );
      for (const block of stripped.matchAll(REFRESH_CONTROL_BLOCK)) {
        REFRESHING_PROP.lastIndex = 0;
        const propMatch = REFRESHING_PROP.exec(block[0]);
        const expr = propMatch?.[1]?.trim();
        const boundToHook =
          expr !== undefined &&
          (expr === 'refreshing' || /\.refreshing$/.test(expr));
        if (!boundToHook) {
          offenders.push(
            `${file}: <RefreshControl> refreshing={${expr ?? '<missing>'}}`
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
