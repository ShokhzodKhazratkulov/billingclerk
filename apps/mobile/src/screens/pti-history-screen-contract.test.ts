import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ptiDurationFlagLabel } from './pti-history-screen-contract';

describe('ptiDurationFlagLabel', () => {
  it('says nothing for an ordinary-length inspection', () => {
    expect(ptiDurationFlagLabel(false)).toBeNull();
  });

  it('reads as a fact, not an accusation, for a flagged one', () => {
    expect(ptiDurationFlagLabel(true)).toBe('Quick inspection');
    expect(ptiDurationFlagLabel(true)).not.toMatch(/flag/i);
  });
});

/**
 * The label states NO NUMBER on purpose — it used to say "Under 2 min" while
 * the flag's only producer, `isPtiFlaggedQuick` (`src/lib/pti-day.ts`), fires
 * at `durationSec < PTI_QUICK_THRESHOLD_SEC` with the threshold at 60 seconds,
 * a plain number mismatch (60s vs "2 min") baked into copy no test read back
 * against the constant that actually produces the flag.
 *
 * This is a text guard, not a real import: `pti-day.ts` lives at the ROOT
 * `src/lib`, whose OWN `@/lib/date-utils` import resolves under the root
 * tsconfig, not `apps/mobile`'s `@` alias (`./src`) — importing it for real
 * from a mobile module would resolve that alias into the wrong tree (C-8's
 * shape, one level removed: not a bundler failure, a silently wrong path).
 * `readFileSync` + a comments-stripped regex reads the SAME source file
 * instead, so if a number is ever put back into the label, this fails unless
 * it matches the constant.
 */
describe('the label never restates a number the constant does not have', () => {
  const HERE = path.dirname(new URL(import.meta.url).pathname);
  const PTI_DAY = readFileSync(
    path.join(HERE, '..', '..', '..', '..', 'src', 'lib', 'pti-day.ts'),
    'utf8'
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  it('reads the real threshold out of pti-day.ts', () => {
    const match = PTI_DAY.match(/PTI_QUICK_THRESHOLD_SEC\s*=\s*(\d+)/);
    expect(match).not.toBeNull();
    // 60, not 120 — the exact drift that made "Under 2 min" wrong.
    expect(Number(match?.[1])).toBe(60);
  });

  it('never mentions a duration number that disagrees with the threshold', () => {
    const match = PTI_DAY.match(/PTI_QUICK_THRESHOLD_SEC\s*=\s*(\d+)/);
    const thresholdSec = Number(match?.[1]);
    const label = ptiDurationFlagLabel(true) ?? '';
    const numbers = label.match(/\d+/g) ?? [];
    for (const found of numbers) {
      // Any number surviving in the label must be the threshold itself (in
      // seconds) or nothing at all — never a converted, easily-stale minute
      // count like the "2" this replaces.
      expect(Number(found)).toBe(thresholdSec);
    }
  });
});
