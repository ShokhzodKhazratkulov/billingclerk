import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `EmptyState` (slop-fix wave, package B1-office) is the one way a screen
 * says "there is nothing here" — flat text, at most one `ActionRow`, no
 * illustration, no icon tile, no headline-with-exclamation. Same source-scan
 * idiom as `typography-guard.test.ts` / `composition-rhythm.guard.test.ts`:
 * comments stripped first, so a guard can never pass by matching its own
 * explaining comment.
 */
const SOURCE = readFileSync(
  path.join(path.dirname(new URL(import.meta.url).pathname), 'empty-state.tsx'),
  'utf8'
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

describe('EmptyState composition guard', () => {
  it('never imports an icon or illustration primitive', () => {
    expect(SOURCE).not.toMatch(/SymbolView|from 'react-native-svg'|<Image\b/);
  });

  it('never hardcodes a literal fontSize/fontWeight — every line uses a mobileTypography role', () => {
    expect(SOURCE).not.toMatch(/fontSize\s*:\s*[0-9]/);
    expect(SOURCE).not.toMatch(/fontWeight\s*:\s*['"][0-9]/);
  });

  it('never hardcodes a hex colour — every colour comes from the palette', () => {
    expect(SOURCE).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('renders at most one ActionRow', () => {
    const matches = SOURCE.match(/<ActionRow\b/g) ?? [];
    expect(matches.length).toBeLessThanOrEqual(1);
  });

  it('never carries a headline-with-exclamation in its own copy', () => {
    expect(SOURCE).not.toMatch(/[A-Za-z][!]['"`]/);
  });
});
