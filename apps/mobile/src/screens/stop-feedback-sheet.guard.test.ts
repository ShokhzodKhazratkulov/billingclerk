import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guards for the Stop Feedback SHEET.
 *
 * `apps/mobile` runs vitest in a `node` environment with no React renderer and
 * collects `*.test.ts` only, so a `.tsx` cannot be rendered here — these are
 * text guards and they say so. What the sheet SAYS is asserted for real in
 * `stop-feedback-copy.test.ts`; what follows pins the drawing decisions whose
 * return would be silent: the rationed colours, the borrowed iconography, and
 * the hand-drawn button.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SHEET = readFileSync(path.join(HERE, 'stop-feedback-sheet.tsx'), 'utf8');
// A guard reads CODE — this file's own prose names every symbol it forbids.
const CODE = SHEET.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('the signal rationing (spec §4)', () => {
  it('spends no green on a satisfaction question', () => {
    // Green is terminal-good only. A green seal in a green tinted tile over a
    // green "DELIVERY SIGNED" overline made "did the stop go smoothly?" the
    // most celebrated object in the evidence flow.
    expect(CODE).not.toMatch(/success|Success/);
    expect(CODE).not.toMatch(/checkmark\.seal/);
  });

  it('spends no amber on the "No" answer', () => {
    // A stop that went badly is feedback, not an exception needing the driver
    // now — and the chip is achromatic either way.
    expect(CODE).not.toMatch(/warning|Warning/);
  });

  it('puts no filled blue glyph on a row that cannot be tapped', () => {
    expect(CODE).not.toMatch(/SymbolView/);
    expect(CODE).not.toMatch(/arrow\.(up|down)\.circle\.fill/);
    expect(CODE).not.toMatch(/hand\.thumbsup|exclamationmark\.bubble/);
  });
});

describe('the composition', () => {
  it('draws no icon in a tinted tile (spec §0)', () => {
    expect(CODE).not.toMatch(/completeMark|tintColor/);
  });

  it('uses the shared achromatic chip idiom, not two hand-built tiles', () => {
    expect(CODE).toMatch(/ChoiceChipGroup/);
    // `selectedChip`/`onSelectedChip` live inside that primitive; a sheet that
    // reaches for `restColor` again is drawing its own selection state.
    expect(CODE).not.toMatch(/restColor|FieldPressable/);
  });

  it('has ONE primary, and it is the real one', () => {
    // "Send feedback" was a `FieldPressable` painted `surfaceMuted` when
    // disabled — the app's disabled primary already derives exactly that, and
    // a second drawing of a button is how the two drift apart.
    expect(CODE).toMatch(/<FieldAction/);
    expect(CODE.match(/<FieldAction/g)).toHaveLength(1);
    expect(CODE).toMatch(/<ActionRow/);
  });

  it('keeps the H1 off the display role', () => {
    // 30pt for "Did this stop go smoothly?" is the loudest type in the app
    // spent on the least consequential question in the flow.
    expect(CODE).not.toMatch(/mobileTypography\.(display|screenTitle|heroTitle)/);
  });

  it('says every sentence through the copy module', () => {
    expect(CODE).toMatch(/STOP_FEEDBACK_COPY\./);
    // No literal driver copy left in the JSX.
    expect(CODE).not.toMatch(/'Send feedback'|'Skip'|Did this stop/);
  });
});
