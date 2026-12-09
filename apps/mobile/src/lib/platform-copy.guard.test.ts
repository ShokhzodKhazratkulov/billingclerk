import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guard for the "iPhone" hardcode: `platformDeviceName` (this module) exists
 * precisely so user-facing copy names the device the driver is actually
 * holding — "iPhone" on iOS, "device" on Android — rather than assuming every
 * phone in the fleet is an iPhone. A literal `iPhone` anywhere else in the
 * screens/components/design/domain/navigation surface is that assumption
 * creeping back in.
 *
 * Comments stripped first, same as `typography-guard.test.ts`: a comment
 * merely mentioning "iPhone" (there are plenty, in prose explaining exactly
 * this fix) must not be able to trip this guard.
 *
 * `platform-copy.ts` itself is exempt — it is the one legitimate place the
 * literal lives, as the fallback branch of `platformDeviceName`.
 */
const MOBILE_SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const SCAN_DIRS = ['screens', 'components', 'design', 'domain', 'navigation'];

const OFFENDERS = SCAN_DIRS.flatMap((dir) => walk(path.join(MOBILE_SRC, dir)))
  .filter((absolute) => path.basename(absolute) !== 'platform-copy.ts')
  .flatMap((absolute) => {
    const relative = path.relative(MOBILE_SRC, absolute).split(path.sep).join('/');
    const stripped = stripComments(readFileSync(absolute, 'utf8'));
    return stripped
      .split(/\r?\n/)
      .map((line, index) => ({ relative, line: index + 1, text: line }))
      .filter((entry) => /\biPhone\b/.test(entry.text));
  });

describe('no surface hardcodes "iPhone" outside platform-copy.ts', () => {
  it('names the device through platformDeviceName, never the literal', () => {
    const offending = OFFENDERS.map(
      (offender) => `${offender.relative}:${offender.line}: ${offender.text.trim()}`
    );
    expect(offending).toEqual([]);
  });
});
