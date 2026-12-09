import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The two PTI entry screens hand `usePtiDraft` their LIVE focus and ask it to
 * replace an abandoned draft.
 *
 * `autoStartSingle: true` is the exact line that minted a phantom draft 23–124
 * ms after every acknowledgement on 2026-09-10 (D-2026-0910-2): the walk screen
 * stays mounted under review → sign → success, and a constant cannot know the
 * driver has left. `replaceAbandoned` is what stops a draft half-walked on a
 * previous day from being resumed — and filed — under that day
 * (D-2026-0910-1). Both are behaviour the decision tests
 * (`pti-draft-lifetime.test.ts`) prove; this guard only pins the wiring, which
 * no unit test can see.
 *
 * Comments are stripped before matching so a comment naming the forbidden
 * constant cannot satisfy or trip the assertions.
 */

const HERE = path.dirname(new URL(import.meta.url).pathname);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('the review screen judges the shift day on its live focus too (review R2)', () => {
  it('pti-review-screen.tsx passes replaceAbandoned: focused and renders the shift-day choice', () => {
    const source = stripComments(
      readFileSync(path.join(HERE, 'pti-review-screen.tsx'), 'utf8')
    );
    expect(source).toMatch(/import \{ useScreenFocused \} from '@\/lib\/use-screen-focused';/);
    expect(source).toMatch(/const focused = useScreenFocused\(\);/);
    expect(source).toMatch(/usePtiDraft\(\s*type,\s*\{\s*replaceAbandoned:\s*focused,?\s*\},?\s*\)/);
    expect(source).not.toMatch(/replaceAbandoned:\s*true/);
    // No auto-start on the review screen: it is not an entry.
    expect(source).not.toMatch(/autoStartSingle/);
    expect(source).toMatch(/<PtiShiftDayConflict\b/);
  });
});

describe('PTI entry screens start drafts only while focused, and set aside abandoned ones', () => {
  for (const file of ['pti-walk-screen.tsx', 'pti-prior-report-screen.tsx']) {
    it(`${file} passes its live focus to BOTH usePtiDraft options and renders the shift-day choice`, () => {
      const source = stripComments(readFileSync(path.join(HERE, file), 'utf8'));
      expect(source).toMatch(/import \{ useScreenFocused \} from '@\/lib\/use-screen-focused';/);
      expect(source).toMatch(/const focused = useScreenFocused\(\);/);
      expect(source).toMatch(
        /usePtiDraft\(\s*type,\s*\{\s*autoStartSingle:\s*focused,\s*replaceAbandoned:\s*focused,?\s*\},?\s*\)/
      );
      expect(source).not.toMatch(/autoStartSingle:\s*true/);
      // `replaceAbandoned: true` is the constant the adversarial review found
      // (D-2026-0910-3): a blurred walk judging the draft the driver is signing.
      expect(source).not.toMatch(/replaceAbandoned:\s*true/);
      // And the driver's choice over a stale draft that holds work is rendered.
      expect(source).toMatch(/<PtiShiftDayConflict\b/);
    });
  }
});
