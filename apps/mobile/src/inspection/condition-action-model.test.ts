import { describe, expect, it } from 'vitest';
import {
  NO_DAMAGE_CONFIRMATION,
  canAttestNoDamage,
  conditionActionModel,
  conditionExitSatisfied,
} from './condition-diagram-contract';

/**
 * The condition surface's DECISIONS — may the driver leave, and may they make
 * the clean claim.
 *
 * Split out of `condition-diagram-contract.test.ts`, which crossed the 600-LOC
 * ratchet when the visibility rule (§18 item 10, defect class C-39) widened both
 * predicates. Split by SUBJECT: the file it left behind covers the GEOMETRY —
 * panels, the tap round trip, marker hit-testing, anchors, saved ids — and this
 * one covers the rules the action bar renders. They share a module and nothing
 * else, so neither file needs the other's fixtures.
 */

describe('the exit contract — a clean car must be claimed, never assumed', () => {
  it('lets a marked vehicle out, and refuses a silent one', () => {
    // The owner's question in one assertion: today a genuinely clean car and a
    // car nobody looked at produce byte-identical records.
    expect(
      conditionExitSatisfied({ liveMarks: 1, noDamageAt: null, conditions: [] })
    ).toBe(true);
    expect(
      conditionExitSatisfied({
        liveMarks: 0,
        noDamageAt: '2026-08-14T12:00:00.000Z',
        conditions: [],
      })
    ).toBe(true);
    expect(
      conditionExitSatisfied({ liveMarks: 0, noDamageAt: null, conditions: [] })
    ).toBe(false);
  });

  it('lets a RECORDED LIMITATION out on its own (owner ruling)', () => {
    // A ticked chip is a statement about the vehicle — "I could not see all of
    // it" — which is exactly what silence is not. Requiring the clean claim on
    // top would have left the honest driver two ways to sign: retract the chip,
    // or invent a mark. Both are worse records than the truth.
    expect(
      conditionExitSatisfied({ liveMarks: 0, noDamageAt: null, conditions: ['Dark'] })
    ).toBe(true);
    // And it is NOT the clean claim: that stays refused.
    expect(
      canAttestNoDamage({
        allRequiredAnglesCovered: true,
        liveMarks: 0,
        conditions: ['Dark'],
      })
    ).toBe(false);
  });

  it('covers the whole truth table', () => {
    // Eight rows now. The silent row — no marks, no claim, no chips — is the
    // one the whole change exists for and it MUST stay false: widening the exit
    // for chips must not widen it for silence.
    const rows: [number, string | null, string[], boolean][] = [
      [0, null, [], false],
      [0, '2026-08-14T12:00:00.000Z', [], true],
      [1, null, [], true],
      [1, '2026-08-14T12:00:00.000Z', [], true],
      [0, null, ['Rain'], true],
      [0, '2026-08-14T12:00:00.000Z', ['Rain'], true],
      [1, null, ['Rain'], true],
      // A blank entry is not a statement — it is the empty array wearing a
      // costume, and it must not open the exit.
      [0, null, ['  '], false],
    ];
    for (const [liveMarks, noDamageAt, conditions, expected] of rows) {
      expect(conditionExitSatisfied({ liveMarks, noDamageAt, conditions })).toBe(
        expected
      );
    }
  });

  it('will not take the clean claim before the walk-around exists', () => {
    // This is what makes the printed word "inspected" true rather than a proxy
    // for a tap. Owner ruling 3 adds a modal on top of it; the friction is not
    // a substitute for the evidence gate.
    expect(
      canAttestNoDamage({
        allRequiredAnglesCovered: false,
        liveMarks: 0,
        conditions: [],
      })
    ).toBe(false);
    expect(
      canAttestNoDamage({
        allRequiredAnglesCovered: true,
        liveMarks: 0,
        conditions: [],
      })
    ).toBe(true);
  });

  it('will not take the clean claim while a mark stands', () => {
    expect(
      canAttestNoDamage({
        allRequiredAnglesCovered: true,
        liveMarks: 1,
        conditions: [],
      })
    ).toBe(false);
  });

  it('will not take the clean claim under a stated visibility limitation', () => {
    // §18 item 10. The driver ticked a chip that says "I could not see the whole
    // car"; certifying that same car undamaged on the same document is a claim
    // the record already contradicts. Every chip counts — a filthy vehicle hides
    // scratches exactly the way darkness does.
    for (const condition of ['Dark', 'Rain', 'Snow', 'DirtyVehicle']) {
      expect(
        canAttestNoDamage({
          allRequiredAnglesCovered: true,
          liveMarks: 0,
          conditions: [condition],
        })
      ).toBe(false);
    }
    // And it is not a count: an unrecognised token from a future or corrupted
    // session still means somebody recorded something, so it still blocks.
    expect(
      canAttestNoDamage({
        allRequiredAnglesCovered: true,
        liveMarks: 0,
        conditions: ['Fog'],
      })
    ).toBe(false);
  });

  it('covers the whole three-dimensional truth table', () => {
    // The predicate is an `&&` chain and a chain fails one term at a time.
    // Enumerated so a dropped term cannot hide behind a row that another term
    // was already failing — which is exactly how the conditions term was
    // missing for three layers with a fully green suite.
    const rows: [boolean, number, string[], boolean][] = [
      [true, 0, [], true],
      [false, 0, [], false],
      [true, 1, [], false],
      [true, 0, ['Rain'], false],
      [false, 1, [], false],
      [false, 0, ['Rain'], false],
      [true, 1, ['Rain'], false],
      [false, 1, ['Rain'], false],
    ];
    for (const [allRequiredAnglesCovered, liveMarks, conditions, expected] of rows) {
      expect(
        canAttestNoDamage({ allRequiredAnglesCovered, liveMarks, conditions })
      ).toBe(expected);
    }
  });
});

describe('conditionActionModel — every action-bar decision, out of the screen', () => {
  const covered = {
    allRequiredAnglesCovered: true,
    liveMarks: 0,
    noDamageAt: null,
    conditions: [] as string[],
  };

  it('offers the clean claim only with eight angles, no marks and nothing claimed yet', () => {
    expect(conditionActionModel(covered).canAttest).toBe(true);
    expect(conditionActionModel(covered).attestBlockedReason).toBeNull();
  });

  it('names WHY it is unavailable, differently for each cause', () => {
    // A disabled control with no sentence is a dead end the driver reads as a
    // broken app. The two causes want different actions, so they get different
    // words.
    const noPhotos = conditionActionModel({ ...covered, allRequiredAnglesCovered: false });
    expect(noPhotos.canAttest).toBe(false);
    expect(noPhotos.attestBlockedReason).toContain('required photo');

    const marked = conditionActionModel({ ...covered, liveMarks: 2 });
    expect(marked.canAttest).toBe(false);
    expect(marked.attestBlockedReason).toContain('already stated');
    expect(marked.attestBlockedReason).not.toBe(noPhotos.attestBlockedReason);
  });

  it('stops offering the claim once it has been made, and says nothing is wrong', () => {
    const done = conditionActionModel({
      ...covered,
      noDamageAt: '2026-08-16T09:00:00.000Z',
    });
    expect(done.attested).toBe(true);
    expect(done.canAttest).toBe(false);
    // Not a refusal: the driver did the thing. A blocked-reason banner here
    // would report success as a problem.
    expect(done.attestBlockedReason).toBeNull();
    expect(done.exitSatisfied).toBe(true);
  });

  it('refuses the exit while the condition is unstated, and says what it wants', () => {
    // The refusal is satisfiable ON THIS SCREEN — mark what was found, or
    // report no damage — which is what keeps it out of defect class C-26.
    const silent = conditionActionModel(covered);
    expect(silent.exitSatisfied).toBe(false);
    expect(silent.exitRefusal).toContain('report no damage');
    expect(conditionActionModel({ ...covered, liveMarks: 1 }).exitRefusal).toBeNull();
  });

  it('never names a remedy the driver cannot reach right now', () => {
    // With photos still missing, "or report no damage" points at a control that
    // is DISABLED. A refusal whose stated remedy is unavailable teaches drivers
    // that the app's messages are decoration — C-26 in miniature. Marking is
    // always available, so it is named in both branches; the clean claim is
    // named as an immediate option only where it can actually be tapped.
    const early = conditionActionModel({ ...covered, allRequiredAnglesCovered: false });
    expect(early.canAttest).toBe(false);
    expect(early.exitRefusal).toContain('mark what you found');
    expect(early.exitRefusal).toContain('capture every required photo');
    expect(early.exitRefusal).not.toBe(conditionActionModel(covered).exitRefusal);

    // Stated as an INVARIANT over the whole table rather than one hand-picked
    // pair: the refusal offers the clean claim as an immediate remedy exactly
    // when the control that makes it is enabled.
    //
    // The conditions axis is inside the loop, not a separate case, because that
    // is the term that was missing: a ticked chip disables the control just as
    // photos do, so the bare "or report no damage" sentence would point at a
    // dead button and the invariant is what forbids it.
    for (const allRequiredAnglesCovered of [true, false]) {
      for (const conditions of [[], ['Rain']]) {
        const model = conditionActionModel({
          allRequiredAnglesCovered,
          liveMarks: 0,
          noDamageAt: null,
          conditions,
        });
        expect(model.exitRefusal?.includes('or report no damage') ?? false).toBe(
          model.canAttest
        );
        // Whenever there IS a refusal it names something the driver can do on
        // this screen right now. With a chip ticked there is no refusal at all
        // — the chip already stated the condition — so the invariant is about
        // refusals that exist, not about forcing one to.
        if (model.exitRefusal !== null) {
          expect(model.exitRefusal).toContain('mark what you found');
        }
        expect(model.exitRefusal === null).toBe(model.exitSatisfied);
      }
    }
  });

  it('refuses the clean claim under a visibility chip, and NAMES the chip', () => {
    // A disabled control that will not say which of four checkboxes disabled it
    // is a dead end the driver reads as a broken app. The sentence carries the
    // chip's own words, so the control it points at is findable.
    const rainy = conditionActionModel({ ...covered, conditions: ['Rain'] });
    expect(rainy.canAttest).toBe(false);
    expect(rainy.attestBlockedReason).toContain('Rain');
    expect(rainy.attestBlockedReason).toContain('cannot be reported clean');

    // The chip's label, NOT the document's: `INSPECTION_CONDITION_LABELS` spells
    // it "Dirty Vehicle" and the button the driver has to find spells it "Dirty
    // vehicle". The refusal belongs to the button.
    const dirty = conditionActionModel({ ...covered, conditions: ['DirtyVehicle'] });
    expect(dirty.attestBlockedReason).toContain('Dirty vehicle');
    expect(dirty.attestBlockedReason).not.toContain('DirtyVehicle');

    // Every ticked chip is named — telling a driver to clear "Dark" while Snow
    // is also ticked sends them back for a second refusal.
    const both = conditionActionModel({ ...covered, conditions: ['Dark', 'Snow'] });
    expect(both.attestBlockedReason).toContain('Dark and Snow');
    expect(both.attestBlockedReason).toContain('those conditions');
    expect(rainy.attestBlockedReason).toContain('that condition');
  });

  it('stops refusing the EXIT once a chip is ticked, without offering the claim', () => {
    // The owner's ruling in one assertion. The chip satisfies the exit, so
    // there is no refusal to print — and the clean claim stays blocked with its
    // own sentence, which is a different field for a different question.
    const snowy = conditionActionModel({ ...covered, conditions: ['Snow'] });
    expect(snowy.exitSatisfied).toBe(true);
    expect(snowy.exitRefusal).toBeNull();
    expect(snowy.canAttest).toBe(false);
    expect(snowy.attestBlockedReason).toContain('Snow');

    // Even with photos still missing: the exit is about STATING the condition,
    // and the driver has. Photos are gated by the signature, not by this.
    const early = conditionActionModel({
      ...covered,
      allRequiredAnglesCovered: false,
      conditions: ['Snow'],
    });
    expect(early.exitSatisfied).toBe(true);
    expect(early.exitRefusal).toBeNull();
    expect(early.canAttest).toBe(false);
  });

  it('names the chip ahead of the photos, because photos clear themselves', () => {
    // Ordering, asserted rather than assumed: a driver who is told "capture
    // every required photo", finishes the walk-around, and only THEN learns the
    // claim was never available has been made to work for nothing.
    const both = conditionActionModel({
      ...covered,
      allRequiredAnglesCovered: false,
      conditions: ['Dark'],
    });
    expect(both.attestBlockedReason).toContain('Dark');
    expect(both.attestBlockedReason).not.toContain('required photo');
    // Marks still win over both: with a mark, the condition IS stated and there
    // is nothing left for the driver to decide.
    const marked = conditionActionModel({
      ...covered,
      liveMarks: 1,
      conditions: ['Dark'],
    });
    expect(marked.attestBlockedReason).toContain('already stated');
  });

  it('never traps the honest driver: every chip state has a way out', () => {
    // The property that motivated the ruling. Whatever the driver ticked, the
    // exit is satisfiable without retracting it and without inventing a mark.
    for (const conditions of [['Dark'], ['Dark', 'Rain'], ['DirtyVehicle']]) {
      const model = conditionActionModel({ ...covered, conditions });
      expect(model.exitSatisfied).toBe(true);
      expect(model.exitRefusal).toBeNull();
      // Marking still works too — the chip does not close any other route.
      expect(
        conditionActionModel({ ...covered, conditions, liveMarks: 1 }).exitSatisfied
      ).toBe(true);
    }
    // And the case the whole feature exists for is untouched: say nothing at
    // all and the exit still refuses.
    expect(conditionActionModel(covered).exitSatisfied).toBe(false);
  });

  it('reports an attestation that is already on the session without re-judging it', () => {
    // `saveSession` retracts the claim the moment a chip is ticked, so this
    // pair should be unreachable in the store. The model still reports it as
    // attested rather than inventing a refusal: the screen's job is to show
    // what the record says, and a control that called the driver a liar over a
    // state the durable layer forbids would be a bug with no cause.
    const stale = conditionActionModel({
      ...covered,
      conditions: ['Rain'],
      noDamageAt: '2026-08-16T09:00:00.000Z',
    });
    expect(stale.attested).toBe(true);
    expect(stale.canAttest).toBe(false);
    expect(stale.attestBlockedReason).toBeNull();
  });

  it('refuses the exit even when the walk-around is incomplete', () => {
    // The one state with no satisfier on this screen is photos, and the exit
    // still refuses: leaving silently is what produced the byte-identical
    // record. The driver's route out is the camera, which the review step names.
    const early = conditionActionModel({ ...covered, allRequiredAnglesCovered: false });
    expect(early.exitSatisfied).toBe(false);
    expect(early.canAttest).toBe(false);
    // A mark is recordable the moment it is seen, whatever else is missing.
    expect(
      conditionActionModel({
        ...covered,
        allRequiredAnglesCovered: false,
        liveMarks: 1,
      }).exitSatisfied
    ).toBe(true);
  });

  it('carries the ruling-3 confirmation copy, and it names the consequence', () => {
    // OWNER RULING 3: the attestation is a deliberate SECOND act because it is
    // what goes on a legal document. The copy lives with the rule so a node
    // test can assert it — the screen that shows it cannot be rendered here.
    expect(NO_DAMAGE_CONFIRMATION.title).toContain('no damage');
    expect(NO_DAMAGE_CONFIRMATION.message).toContain('bill of lading');
    expect(NO_DAMAGE_CONFIRMATION.confirmLabel).not.toBe('OK');
  });
});

