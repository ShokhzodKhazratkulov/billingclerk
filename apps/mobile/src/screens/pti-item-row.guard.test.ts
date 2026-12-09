import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The walk row has NO Pass control, and the screen has exactly ONE primary.
 *
 * This guard began life protecting E1 (a selected "Pass" segment filled with a
 * bare `palette.success` — a solid green drawn 49 times per inspection, against
 * foundation.ts's achromatic-selection law). The PTI redesign removed the
 * control the defect lived on: a row is now label + `help` + chevron, and the
 * affirmative record is made once per ZONE by the screen's single primary
 * (49 CFR 396.11(a)(2)(i), exception-based reporting).
 *
 * So the rule is restated at the level that now decides it. Putting a per-row
 * Pass/Fail/N/A control back — or a second full-width primary on the walk —
 * would restore BOTH the 49-decision screen the owner called "very exhaustive"
 * and the colour-monopoly violation, while every other test stayed green.
 *
 * Comments are stripped before matching: several assertions below are about
 * code that must be ABSENT, and a comment naming it would satisfy them.
 */

const HERE = path.dirname(new URL(import.meta.url).pathname);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function read(relative: string): string {
  return stripComments(readFileSync(path.join(HERE, relative), 'utf8'));
}

const ROW = read('pti-item-row.tsx');
const WALK = read('pti-walk-screen.tsx');
const SHEET = read('pti-defect-sheet.tsx');
const GATE = read('pti-prior-report-screen.tsx');

describe('pti-item-row: the row reports exceptions, it does not collect verdicts', () => {
  it('renders no Pass / Fail / N/A control of its own', () => {
    expect(ROW).not.toMatch(/'Pass'/);
    expect(ROW).not.toMatch(/'NA'/);
    expect(ROW).not.toMatch(/ChoiceChipGroup/);
    expect(ROW).not.toMatch(/pti-result-/);
  });

  it('never writes an answer — it only opens the sheet', () => {
    expect(ROW).not.toMatch(/onChange\b/);
    expect(ROW).toMatch(/onPress:\s*\(\)\s*=>\s*void/);
  });

  it('keeps colour rationed: no palette.success, danger only for a real defect', () => {
    // The achromatic-selection law's original subject. Nothing on this row may
    // reach for the success family at all now that there is no Pass state.
    expect(ROW).not.toMatch(/palette\.success/);
    expect(ROW).toMatch(/state\.tone === 'danger'\s*\?\s*palette\.dangerInk/);
  });

  it('is a flat list row, not a card: hairline separator, no radius of its own', () => {
    expect(ROW).toMatch(/borderBottomWidth:\s*StyleSheet\.hairlineWidth/);
    expect(ROW).not.toMatch(/borderRadius/);
  });

  it('clears the ≥56pt walk-row floor, itself above the 44pt touch target', () => {
    expect(ROW).toMatch(/minHeight:\s*56/);
  });

  it('derives its status word from the pure contract, never from inline strings', () => {
    expect(ROW).toMatch(/from '@\/pti\/pti-zone-contract'/);
    expect(ROW).toMatch(/ptiRowState\(/);
    expect(ROW).not.toMatch(/'Needs repair'/);
  });
});

describe('pti-walk-screen: exactly one primary, and the severity control lives in the sheet', () => {
  it('keeps the primary intrinsic-height when the footer stacks for large text', () => {
    // Live iPhone 17e, accessibility-large: flex:1 on the vertical wrapper
    // collapsed its intrinsic height and put the button below the viewport.
    expect(WALK).toMatch(/accessibilityLayout && styles\.footerPrimaryStacked/);
    expect(WALK).toMatch(/footerPrimaryStacked:\s*\{\s*flex:\s*0\s*\}/);
    expect(WALK).toMatch(/footer:\s*\{\s*flexShrink:\s*0/);
  });

  it('renders exactly one primary FieldAction (the zone button)', () => {
    // `tone` defaults to 'primary', so a FieldAction with no tone IS a
    // primary. The only other one on this screen is the conditional zone's
    // `tone="secondary"` skip.
    const actions = [...WALK.matchAll(/<FieldAction\b[\s\S]*?\/>/g)].map((m) => m[0]);
    const primaries = actions.filter((tag) => !/tone=/.test(tag));
    expect(primaries).toHaveLength(1);
    expect(actions.filter((tag) => /tone="secondary"/.test(tag))).toHaveLength(1);
  });

  it('has no per-row result control anywhere on the screen', () => {
    expect(WALK).not.toMatch(/pti-result-/);
    expect(WALK).not.toMatch(/ChoiceChipGroup/);
  });

  it('the one primary is labelled by the pure contract, not by inline copy', () => {
    expect(WALK).toMatch(/walkPrimaryLabel\(/);
    expect(WALK).not.toMatch(/'All clear/);
  });

  it('the chip rail is gone — a determinate stepper replaced it', () => {
    expect(WALK).not.toMatch(/accessibilityRole="tablist"/);
    expect(WALK).not.toMatch(/accessibilityRole="tab"/);
    expect(WALK).toMatch(/zoneStepperAccessibilityLabel\(/);
  });
});

describe('pti-defect-sheet: the note gate and the severity control', () => {
  it('gates its own primary on a non-empty note', () => {
    expect(SHEET).toMatch(/disabled=\{!noted \|\| \(requireDefectPhoto && photoCount === 0\)\}/);
    expect(SHEET).toMatch(/note\.trim\(\)\.length > 0/);
  });

  it('keeps the critical out-of-service lock', () => {
    expect(SHEET).toMatch(/pti-critical-oos-lock/);
    expect(SHEET).toMatch(/Critical failure · this rig will be placed out of service/);
  });

  it('selection in the severity control stays achromatic', () => {
    expect(SHEET).toMatch(/selected \? palette\.selectedChip : palette\.surfaceMuted/);
    expect(SHEET).not.toMatch(/palette\.success/);
  });

  it('detector self-test: a fixture reintroducing a per-row Pass segment is caught', () => {
    const broken = `
      const RESULTS = [{ value: 'Pass' }, { value: 'Fail' }, { value: 'NA' }];
      <FieldPressable testID={\`pti-result-\${item.key}-pass\`} />
    `;
    expect(broken).toMatch(/'Pass'/);
    expect(broken).toMatch(/pti-result-/);
  });
});

describe('pti-prior-report-screen: a defect with no row today cannot be carried (F2)', () => {
  it('asks the pure contract whether the item still exists, never the row itself', () => {
    expect(GATE).toMatch(/priorDefectOnTodaysChecklist\(defect, template\)/);
  });

  it('FIXES the disposition to Confirmed rather than merely defaulting it', () => {
    // `dispositions[defect.id] ?? 'Confirmed'` alone would let a stale entry in
    // local state re-open a StillPresent the submission can never satisfy.
    expect(GATE).toMatch(
      /carriable\(defect\)\s*\?\s*\(dispositions\[defect\.id\] \?\? 'Confirmed'\)\s*:\s*'Confirmed'/
    );
  });

  it('renders the read-only reason instead of the Confirm / Still present control', () => {
    expect(GATE).toMatch(/!carriable \? \(/);
    expect(GATE).toMatch(/Not on today’s checklist/);
    expect(GATE).toMatch(/not-on-checklist/);
  });

  it('carries the item address into the draft so the submit can re-derive it (F3)', () => {
    expect(GATE).toMatch(/sectionKey: defect\.sectionKey/);
    expect(GATE).toMatch(/itemKey: defect\.itemKey/);
  });
});

describe('pti-transport: the wire never carries a contradiction (F3/F4)', () => {
  const TRANSPORT = stripComments(
    readFileSync(path.join(HERE, '..', 'pti', 'pti-transport.ts'), 'utf8')
  );

  it('re-derives priorReview from the answers in the same request', () => {
    expect(TRANSPORT).toMatch(
      /resolvePriorReviewForSubmission\(draft\.priorReview, draft\.answers\)/
    );
    // Never the stored record verbatim — that is the defect.
    expect(TRANSPORT).not.toMatch(/JSON\.stringify\(draft\.priorReview\)/);
  });

  it('sends only zone rows the driver actually closed', () => {
    expect(TRANSPORT).toMatch(/submittableZoneTimings\(draft\.zoneTimings\)/);
    expect(TRANSPORT).not.toMatch(/JSON\.stringify\(draft\.zoneTimings\)/);
  });
});
