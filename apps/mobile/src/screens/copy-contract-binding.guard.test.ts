import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guards binding three copy-fix screens to the contract functions the
 * fix wave introduced for them. Each fix was a pure decision extracted into a
 * small module and unit-tested there — but nothing pinned the SCREEN itself
 * to calling it. Reverting any one of the three screens to its retired,
 * unconditional/hardcoded literal leaves the whole suite green: the contract
 * module's own tests never see the screen at all.
 *
 * `apps/mobile` has no React renderer — `vitest.config.ts` is
 * `environment: 'node'` and collects `*.test.ts` only — so these are text
 * guards over comment-stripped source, the same shape as
 * `stop-closeout-screen.guard.test.ts`.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const read = (relative: string): string =>
  stripComments(readFileSync(path.join(HERE, relative), 'utf8'));

describe('WorkspaceSwitcher stays bound to shouldShowSyncNotice (D-2026-0909-12)', () => {
  const CODE = read('../components/workspace-switcher.tsx');

  it('gates the caution note on the contract function, not a bare literal', () => {
    // The note used to render UNCONDITIONALLY. Anchor on the gate call itself
    // — if a revert drops it (restoring the old unconditional branch, or
    // swapping in a hand-rolled `unsentCount > 0`), this call disappears.
    const gateIndex = CODE.indexOf('shouldShowSyncNotice(unsentCount)');
    expect(gateIndex).toBeGreaterThan(-1);

    // The retired shape rendered the sentence with NOTHING gating it at all.
    // The literal legitimately appears in this file (JSX text has to live
    // somewhere), but only ever AFTER the gate call — never earlier, which is
    // what an unconditional revert would produce.
    const beforeGate = CODE.slice(0, gateIndex);
    expect(beforeGate).not.toMatch(/Finish syncing before switching\./);

    // And it must actually sit inside the branch the gate call opens, not
    // merely appear somewhere later in the file by coincidence.
    const afterGate = CODE.slice(gateIndex, gateIndex + 300);
    expect(afterGate).toMatch(/Finish syncing before switching\./);

    // Exactly one occurrence — a second copy elsewhere would be a second,
    // possibly ungated, sentence.
    expect(CODE.match(/Finish syncing before switching\./g)).toHaveLength(1);
  });
});

describe('PtiHistoryScreen stays bound to ptiDurationFlagLabel (D-2026-0909-13)', () => {
  const CODE = read('./pti-history-screen.tsx');

  it('reads the row flag through the contract function, never the office literal', () => {
    expect(CODE).toMatch(/ptiDurationFlagLabel\(/);
    // "Flagged quick" is the retired, telemetry-vocabulary sentence this
    // function replaced; it must never come back onto the driver's screen.
    expect(CODE).not.toMatch(/Flagged quick/i);
  });
});

describe('PtiSuccessScreen stays bound to ptiSuccessEmptyCopy (D-2026-0909-10)', () => {
  const CODE = read('./pti-success-screen.tsx');

  it('reads the empty-draft branch through the contract function, never a bare literal', () => {
    expect(CODE).toMatch(/ptiSuccessEmptyCopy\(/);
    expect(CODE).toMatch(/emptyCopy\.title/);
    expect(CODE).toMatch(/emptyCopy\.detail/);
    // Both retired-shape literals the contract module now owns exclusively —
    // if either comes back here directly, the branch has been hand-restated
    // and can drift from the acknowledgement-window logic that decides it.
    expect(CODE).not.toMatch(/Nothing left to send/);
    expect(CODE).not.toMatch(/Logged on the server/);
  });

  it('the Today PTI card keeps no score: the streak pill stays gone (DOT record surface)', () => {
    const card = read('pti-today-card.tsx');
    expect(card).not.toMatch(/day streak/);
    expect(card).not.toMatch(/\bstreak\b\s*>/);
  });
});
