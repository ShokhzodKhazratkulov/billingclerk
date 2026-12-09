import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guard for `StopAction` in `operational-components.tsx` (Phase 2 fix round,
 * F4). `Call` and `Route` sit `stopActions.gap: 8` apart horizontally; a
 * uniform `hitSlop={8}` on each 36pt-tall action therefore extended 8pt into
 * that same 8pt gutter from BOTH sides, so the two hit rects touched (and
 * could overlap on a slightly-off tap). The fix zeroes the horizontal slop
 * and keeps the vertical slop that clears the 44pt accessibility floor.
 *
 * A render-based hit-test isn't available in this repo's test setup (no
 * `@testing-library/react-native`), so this pins the source the same way
 * every other `*.guard.test.ts` in this tree does.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SOURCE = readFileSync(path.join(HERE, 'operational-components.tsx'), 'utf8');
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function stopActionHitSlop(): string {
  const start = CODE.indexOf('function StopAction(');
  expect(start).toBeGreaterThan(-1);
  const body = CODE.slice(start, CODE.indexOf('function ', start + 1));
  const match = body.match(/hitSlop=\{([^}]*\{[^}]*\}[^}]*)\}/);
  expect(match).not.toBeNull();
  return match![1];
}

describe('StopAction hitSlop', () => {
  it('has zero horizontal slop, so Call and Route hit rects never overlap the 8pt gutter', () => {
    const hitSlop = stopActionHitSlop();
    expect(hitSlop).toMatch(/left:\s*0/);
    expect(hitSlop).toMatch(/right:\s*0/);
  });

  it('keeps 8pt of vertical slop, clearing the 44pt touch-target floor (36 + 2*8 = 52)', () => {
    const hitSlop = stopActionHitSlop();
    expect(hitSlop).toMatch(/top:\s*8/);
    expect(hitSlop).toMatch(/bottom:\s*8/);
  });
});
