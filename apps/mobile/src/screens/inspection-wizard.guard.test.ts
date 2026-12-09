import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guards for the rest of the driver inspection wizard — the screen
 * shell, its footer, its step chips, and the condition-diagram panel that both
 * the review step and the standalone diagram screen compose.
 *
 * Text guards, and honest about it: `apps/mobile` runs vitest in a `node`
 * environment with no React renderer and collects only `.ts`, so a `.tsx` is
 * unrenderable here. What follows pins the properties whose violation is
 * SILENT — a colour spent on the wrong fact and a duplicated eyebrow both
 * type-check, lint clean, and pass every unit test in this package. The
 * screenshot round is what proves the pixels.
 *
 * Comments stripped first, positives and negatives alike: a guard that reads
 * its own explaining prose protects nothing, and a positive that reads
 * unstripped stays green over code that has been deleted with a comment left
 * behind naming it.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const DESIGN = path.join(HERE, '..', 'design');

function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

const SCREEN = code(path.join(HERE, 'inspection-screen.tsx'));
const FOOTER = code(path.join(HERE, 'inspection-status.tsx'));
const CHIPS = code(path.join(HERE, 'inspection-step-chips.tsx'));
const STEP_CONTENT = code(path.join(HERE, 'inspection-step-content.tsx'));
const PANEL = code(path.join(DESIGN, 'inspection', 'condition-diagram-panel.tsx'));

// The same detector `composition-rhythm.guard.test.ts` uses, applied to the
// two wizard files that sit OUTSIDE its `*-screen.tsx` scope but render
// screen-level chrome all the same (D2-9).
const OVERLINE_ROLES = ['overline', 'instrumentLabel', 'microLabel', 'tinyLabel'];

function usesOverlineRole(source: string): boolean {
  return OVERLINE_ROLES.some((role) =>
    new RegExp(`\\.\\.\\.mobileTypography\\.${role}\\b|mobileTypography\\.${role}\\b`).test(
      source
    )
  );
}

describe('D2-9: no overline soup in the inspection flow', () => {
  it('the diagram panel titles the vehicle side in sentence case, not DRIVER SIDE', () => {
    // Measured (driver__vehicle-condition__light.png): DRIVER SIDE /
    // PASSENGER SIDE / FRONT — three uppercase eyebrows on one screen, where
    // COMPOSITION_SPEC §4 allows one. The labels are authored sentence-case
    // in FRAME_VIEWS; only the type role was shouting them.
    expect(usesOverlineRole(PANEL)).toBe(false);
    expect(PANEL).toContain('mobileTypography.sectionTitle');
  });

  it('the step content renders no overline at all', () => {
    expect(usesOverlineRole(STEP_CONTENT)).toBe(false);
  });

  it('the screen no longer restates its own native header as an eyebrow', () => {
    // The route sets the native title ("Delivery inspection"); the body
    // printed "DELIVERY EVIDENCE" one line below it. Spec §1: a pushed screen
    // opens with the OBJECT, not a restatement of the header.
    expect(SCREEN).not.toContain('styles.eyebrow');
    expect(SCREEN).not.toContain('evidence</Text>');
  });
});

describe('D2-6: wizard progress is achromatic', () => {
  it('spends no green on a step the driver has merely walked past', () => {
    // Measured (driver__inspection-signcheck__light.png): two green success
    // chips stamped over an inspection whose evidence had not left the phone,
    // beside a red banner saying exactly that. Green is rationed to terminal
    // good (Delivered / Paid / Synced), and "step done" is not that.
    expect(CHIPS).not.toContain('successSoft');
    expect(CHIPS).not.toContain('palette.success');
  });

  it('still distinguishes a completed chip — with ink, not hue', () => {
    expect(CHIPS).toContain('palette.ink');
    expect(CHIPS).toContain('completed');
  });
});

describe('D2-7: the wizard primary carries its own state', () => {
  it('derives readiness from the contract rather than a local branch', () => {
    expect(SCREEN).toContain('stepReadiness(');
    expect(SCREEN).toContain('conditionExitSatisfied(');
  });

  it('re-asserts canFinish on the sign step, which the chips let a driver jump to', () => {
    expect(SCREEN).toMatch(/finishBlocked\s*=\s*step === 'sign' && !canFinish\(capture\)/);
  });

  it('reads the S2 three-way through the existing authority, never a fourth spelling', () => {
    // `conditionExitSatisfied` is the single predicate for "a mark, OR a
    // no-damage attestation, OR a ticked visibility chip". Re-deriving it here
    // is exactly the drift (C-17) that let the review step call an honest
    // driver silent while `canFinish` let them sign.
    expect(SCREEN).not.toMatch(/capture\.conditionsRecorded/);
    expect(SCREEN).not.toMatch(/conditionsForbidCleanClaim/);
  });

  it('disables the footer primary and shows why, instead of drawing it live', () => {
    expect(FOOTER).toMatch(/disabled = working \|\| !ready/);
    expect(FOOTER).toContain('blockedReason');
  });
});

describe('D2-10: one footer geometry', () => {
  it('offers a left control on every step, not only after the first', () => {
    // Photos drew a single full-width button, Review/Sign drew Back + primary,
    // and the signed state drew a status word with a right-offset primary —
    // three geometries in one wizard. The left slot is unconditional now
    // (Close on the first step and once signed, Back in between).
    expect(FOOTER).not.toMatch(/\{index > 0 \? \(/);
    expect(FOOTER).toMatch(/index === 0\s*\n?\s*\? 'Close inspection'/);
  });

  it('says the sync fact once, as a status line above the bar', () => {
    expect(FOOTER).toContain('<StatusIndicator');
    expect(FOOTER).toContain('status.label');
    expect(STEP_CONTENT).not.toContain('syncFoldLine');
  });

  it('clears the taller footer on the scroll container', () => {
    const styles = code(path.join(HERE, 'inspection-screen.styles.ts'));
    expect(styles).toContain(
      'mobileLayout.bottomClearance + mobileLayout.sectionGap'
    );
  });
});

describe('D2-8: the legal diagram is not the dimmest object on its screen', () => {
  it('draws the outline in ink on a surface frame, not mid-grey on grey', () => {
    expect(PANEL).toContain('tintColor={palette.ink}');
    expect(PANEL).not.toContain('backgroundColor: palette.surfaceMuted');
  });

  it('changes no asset path — the frame-assets invariant is untouched', () => {
    expect(PANEL).toContain('FRAME_ASSETS[bodyType][panel.artView]');
  });
});
