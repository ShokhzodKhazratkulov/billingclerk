import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');

function read(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), 'utf8');
}

describe('mobile brand tokens mirror the web artifact', () => {
  it('is byte-identical to the web generated tokens', () => {
    // One token source, one generator, one artifact. The mobile copy exists
    // only because Metro cannot resolve across the monorepo boundary; if these
    // ever diverge, the two apps are drawing different brands.
    expect(read('apps/mobile/src/design/generated/brand-tokens.ts')).toBe(
      read('src/theme/generated/brand-tokens.ts')
    );
  });

  it('does not extend the owner-narrowed web generator', () => {
    // src/brand/technical-contracts.test.ts keeps the shared generator web-only.
    // Mobile mirrors its output rather than adding an output to it, so that
    // contract must keep holding from this side too.
    const generator = read('scripts/generate-brand-tokens.mjs');

    expect(generator).not.toContain('apps/mobile');
    expect(generator).not.toContain('--mobile-output');
    expect(generator).not.toContain('mobileOutput');
  });
});
