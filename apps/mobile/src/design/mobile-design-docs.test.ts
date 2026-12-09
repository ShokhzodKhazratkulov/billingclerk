import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A15(c): two docs described a `safety` orange color role that does not
 * exist in `MobilePalette` — Kinetic Capacity replaced it with `action`
 * (Operational Cyan on light surfaces, Bright Cyan on dark). Pins the drift
 * fixed, not new doc content: these assert the specific broken phrases are
 * gone, not any particular replacement wording.
 */
const REPO_ROOT = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '..',
  '..',
  '..',
  '..'
);

const DESIGN_SYSTEM_DOC = readFileSync(
  path.join(REPO_ROOT, 'docs/mobile/phase-3/MOBILE_DESIGN_SYSTEM.md'),
  'utf8'
);
const SCREEN_DIRECTION_LOG = readFileSync(
  path.join(REPO_ROOT, 'docs/mobile/phase-2/SCREEN_DIRECTION_LOG.md'),
  'utf8'
);

describe('the docs no longer claim a `safety` color role exists', () => {
  it('MOBILE_DESIGN_SYSTEM.md drops the safety-orange / `safety` role claims', () => {
    expect(DESIGN_SYSTEM_DOC).not.toMatch(/safety orange/i);
    expect(DESIGN_SYSTEM_DOC).not.toMatch(/`safety` marks/);
  });

  it('SCREEN_DIRECTION_LOG.md drops the mineral/safety palette and safety-action claims', () => {
    expect(SCREEN_DIRECTION_LOG).not.toMatch(/mineral\/safety palette/);
    expect(SCREEN_DIRECTION_LOG).not.toMatch(/field mark, safety action/);
  });

  it('both docs still name the real role that replaced it', () => {
    expect(DESIGN_SYSTEM_DOC).toMatch(/`action`/);
    expect(SCREEN_DIRECTION_LOG).toMatch(/`action`/);
  });
});
