import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A15(b): the aspirational five-tab table whose only consumers were itself
 * and a shape test is retired.
 *
 * Scans the whole tree rather than one file, because the realistic way a
 * retired name comes back is a NEW export somewhere else, not an edit to
 * `role-navigation.ts`. An import-based check would miss that; a text scan
 * does not. Comments are stripped first (rule 4) — this file's own docstring
 * legitimately names the retired identifier to explain what it is checking
 * for, and that must not be able to satisfy, or trip, the guard itself. This
 * file is also excluded from the scan for the same reason.
 */
const RETIRED_NAME = ['TARGET', 'ROLE', 'TABS'].join('_');
const HERE = new URL(import.meta.url).pathname;
const SRC_ROOT = path.join(path.dirname(HERE), '..');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function collectFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe('TARGET_ROLE_TABS stays retired', () => {
  it('has zero code-level mentions anywhere under apps/mobile/src', () => {
    const offenders = collectFiles(SRC_ROOT).filter((file) => {
      if (file === HERE) return false;
      const stat = statSync(file);
      if (!stat.isFile()) return false;
      return stripComments(readFileSync(file, 'utf8')).includes(RETIRED_NAME);
    });
    expect(offenders).toEqual([]);
  });
});
