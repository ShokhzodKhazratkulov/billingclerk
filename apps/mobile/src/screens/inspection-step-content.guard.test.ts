import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guard for the review step's condition line.
 *
 * A text guard, and honest about it: this package runs vitest in a `node`
 * environment with no React renderer and collects only `.ts`. The property it
 * pins is the one whose violation is silent — the surface printed a positive
 * claim about a vehicle off `markCount === 0`, which is silence, and silence is
 * what a vehicle nobody looked at also produces.
 *
 * Comments stripped first: this file names the deleted string in its own prose.
 */
const CODE = readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    'inspection-step-content.tsx'
  ),
  'utf8'
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

describe('the review step no longer claims a clean vehicle off silence', () => {
  it('has deleted the unbacked sentence', () => {
    expect(CODE).not.toContain('No condition exceptions recorded for this vehicle');
  });

  it('derives the condition claim from the durable attestation through the contract module, not a local branch', () => {
    // S4 (Phase 2 composition rebuild) moved the three-state rule into
    // `inspection-review-contract.ts` — this package has no React renderer,
    // so a rule left inline here is untestable by construction, same reason
    // `condition-diagram-contract.ts` exists beside its screen. See
    // `inspection-review-contract.test.ts` for the branch coverage this used
    // to need here directly.
    expect(CODE).toMatch(
      /reviewConditionClaim\(\s*markCount,\s*session\.conditionNoDamageAt,\s*session\.conditions\s*\)/
    );
    expect(CODE).toContain('reviewConditionClaimLine(');
    // Neither state string may be re-typed locally: a local copy is exactly
    // the drift the contract module exists to prevent, and it would pass
    // this file's own naive `toContain` checks while drifting from the
    // contract's wording.
    expect(CODE).not.toContain("Confirm this vehicle's condition.");
    expect(CODE).not.toContain('You reported no damage on this vehicle.');
  });

  it('keeps the prompt visible even when the photo warning is showing', () => {
    // The old condition was `signWarning || markCount > 0`, so a vehicle
    // missing a photo never saw the condition line at all — the driver
    // discovered the second requirement only after satisfying the first.
    // `reviewConditionClaim` takes `markCount` and `conditionNoDamageAt`
    // only — `signWarning` never gates whether the claim line renders.
    expect(CODE).not.toContain('signWarning || markCount > 0');
    expect(CODE).toMatch(/reviewConditionClaim\(\s*markCount,/);
  });

  it('passes the ticked visibility chips, so an honest driver is not called silent (D2-7, S2)', () => {
    // The S2 attestation-visibility ruling (RELEASE_SOURCE_PIN_LOG,
    // 2026-08-16) says a ticked chip IS a statement about the vehicle, and
    // `canFinish` has honoured it since. This step did not: it read the same
    // session as "unstated" and printed an amber "Confirm this vehicle's
    // condition." over a driver who had already been honest — beside a
    // primary that let them through anyway. `session.conditions` reaching the
    // contract is what makes the two surfaces agree.
    expect(CODE).toContain('session.conditions');
  });
});

describe('panel round-2 (P5): the pre-signature cue sits above the fold', () => {
  it('renders the flat status line before the "Evidence review" section title', () => {
    // Composition rebuild follow-up: this used to be an uppercase "EVIDENCE
    // REVIEW" overline (a second overline on a screen that already carries
    // one at the top — spec §4 allows one). It is now the sentence-case
    // `sectionTitle` role; the ordering guarantee this test pins is unchanged.
    const summaryIndex = CODE.indexOf('styles.summaryLine');
    const sectionTitleIndex = CODE.indexOf('Evidence review');
    expect(summaryIndex).toBeGreaterThan(-1);
    expect(sectionTitleIndex).toBeGreaterThan(-1);
    expect(summaryIndex).toBeLessThan(sectionTitleIndex);
  });

  it('renders the flat status line before the diagram stack', () => {
    const summaryIndex = CODE.indexOf('styles.summaryLine');
    const diagramIndex = CODE.indexOf('styles.diagramGroup');
    expect(diagramIndex).toBeGreaterThan(-1);
    expect(summaryIndex).toBeLessThan(diagramIndex);
  });
});

describe('F8: the typed signer name survives an app kill on the sign step', () => {
  it('no longer holds signerName in React state alone', () => {
    // The old handler was the bare state setter with nothing durable behind
    // it: `onChangeText={setSignerName}`. A kill between keystroke and Finish
    // lost the name — Finish is the ONLY place that used to persist it
    // (finish-contract.ts:205).
    expect(CODE).not.toContain('onChangeText={setSignerName}');
  });

  it('persists signerName on every keystroke, the same idiom as odometer/conditions/comments', () => {
    expect(CODE).toContain('persist({ signerName: value })');
  });
});


describe('D2-3: the evidence leads its own section, the diagrams follow', () => {
  it('renders the photo grid BEFORE the condition diagrams', () => {
    // Measured (driver__inspection-review__light.png): "Evidence review"
    // opened onto two EMPTY stock car outlines and the eight real photos —
    // the evidence the heading names — started below the fold.
    const title = CODE.indexOf('Evidence review');
    const grid = CODE.indexOf('<EvidenceReviewGrid');
    const diagrams = CODE.indexOf('styles.diagramGroup');
    expect(title).toBeGreaterThan(-1);
    expect(grid).toBeGreaterThan(title);
    expect(diagrams).toBeGreaterThan(grid);
  });

  it('collapses the diagrams to one line when there is nothing marked on them', () => {
    expect(CODE).toContain('No condition marks');
    // The collapse is keyed off the mark count, not off a truthy panel array —
    // `conditionPanels` always returns panels, which is why the empty state
    // used to render two full-width blanks.
    expect(CODE).toMatch(/markCount === 0 \?/);
  });
});

describe('D2-4: one mark per photo-tile state', () => {
  it('never draws a bare checkmark beside the circle that already carries one', () => {
    // The tile printed `{captured ? '✓' : index + 1}` in the leading circle
    // AND a trailing `checkmark` SymbolView off the same condition, so
    // "captured" shouted at double weight and "synced" — the state that
    // actually differs — had nothing left to say it with.
    const trailing = CODE.slice(CODE.indexOf('styles.angleText'));
    const tile = trailing.slice(0, trailing.indexOf('</FieldPressable>'));
    expect(tile).toContain('checkmark.icloud.fill');
    expect(tile).not.toMatch(/name="checkmark"/);
    expect(tile).not.toMatch(/'checkmark'/);
  });
});

describe('D2-5/D2-12: one container grammar, no instruction inside the instrument', () => {
  it('uses the shared ActionRow for the condition drill-in, not a local slab', () => {
    expect(CODE).toContain('<ActionRow');
    expect(CODE).not.toContain('styles.conditionRow');
  });

  it('lifts the "Conditions" heading out of the odometer card onto the canvas', () => {
    const heading = CODE.indexOf('title="Conditions"');
    expect(heading).toBeGreaterThan(-1);
    expect(CODE.slice(heading - 200, heading)).toContain('<SectionHeader');
  });

  it('has deleted the instructional body from the progress instrument', () => {
    expect(CODE).not.toContain('Capture every required view');
    // And the fold line with it: the sync fact is stated once, in the footer.
    expect(CODE).not.toContain('styles.syncFoldLine');
  });
});

describe('D2-11: the sign step has one form grammar', () => {
  it('no longer wraps the signer name field in a card the pad below does not get', () => {
    const sign = CODE.slice(CODE.indexOf('Legal handoff'));
    const nameField = sign.indexOf('accessibilityLabel="Signer full name"');
    expect(nameField).toBeGreaterThan(-1);
    expect(sign.slice(0, nameField)).not.toContain('styles.fieldCard');
  });

  it('renders the captured signature, not a green reassurance chip', () => {
    expect(CODE).toContain('imageUri={session.signatures');
    expect(CODE).not.toContain('signature saved offline');
  });
});
