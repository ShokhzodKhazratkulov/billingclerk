import { describe, expect, it } from 'vitest';
import {
  answerKey,
  defectSummary,
  isSafeToOperate,
  type PtiAnswers,
} from './pti-domain';
import {
  attestationEquipmentLabel,
  attestationParagraph,
  buildPtiZones,
  carryForwardAnswers,
  certificationLine,
  clearZoneAnswers,
  priorDefectOnTodaysChecklist,
  recordZoneCleared,
  recordZoneEntered,
  resolvePriorReviewForSubmission,
  submittableZoneTimings,
  verdictHeadline,
  verdictSafetyLine,
} from './pti-zone-contract';
import { defects, v1, v2 } from './pti-zone-fixtures';

/**
 * WHAT THE WALK ADDS UP TO: the close screen's derived verdict and its
 * attestation, the 49 CFR 396.13 prior-report gate (including the three
 * adversarial-review fixes F2/F3/F4), and the silent zone telemetry.
 *
 * Split from `pti-zone-contract.test.ts`, which covers zone construction, row
 * state and the primary's label; the shared template and prior-report fixtures
 * live in `pti-zone-fixtures.ts`.
 */

describe('the close screen verdict — derived, never chosen', () => {
  const zone = () => buildPtiZones(v2)[0];

  it('reads "No defects found" on the clean path', () => {
    const answers = clearZoneAnswers(zone(), {});
    expect(verdictHeadline(defectSummary(v2, answers))).toBe('No defects found');
    expect(verdictSafetyLine(isSafeToOperate(v2, answers))).toBe('Safe to operate');
  });

  it('names the out-of-service count and flips the safety line', () => {
    const target = zone().items.find((item) => item.critical)!;
    const answers: PtiAnswers = {
      [answerKey('cab_running', target.key)]: {
        result: 'Fail',
        note: 'no build',
        severity: 'OutOfService',
      },
      [answerKey('walk_around', 'tires')]: {
        result: 'Fail',
        note: 'low tread',
        severity: 'Minor',
      },
    };
    const summary = defectSummary(v2, answers);
    expect(verdictHeadline(summary)).toBe('2 defects · 1 out of service');
    expect(verdictSafetyLine(isSafeToOperate(v2, answers))).toBe(
      'Not safe to operate — will be placed out of service'
    );
  });

  it('a minor-only report is still safe to operate', () => {
    const answers: PtiAnswers = {
      [answerKey('walk_around', 'tires')]: {
        result: 'Fail',
        note: 'scuff',
        severity: 'Minor',
      },
    };
    expect(verdictHeadline(defectSummary(v2, answers))).toBe('1 defect');
    expect(isSafeToOperate(v2, answers)).toBe(true);
  });
});

describe('the attestation paragraph', () => {
  it('names the rig, not dispatch bookkeeping', () => {
    expect(attestationEquipmentLabel('Truck 101 + Trailer 7 · assigned trip')).toBe(
      'Truck 101 + Trailer 7'
    );
    expect(attestationEquipmentLabel('Truck 101 · your rig')).toBe('Truck 101');
    expect(attestationEquipmentLabel('Truck 101')).toBe('Truck 101');
  });

  it('omits the 396.13 sentence when no prior review happened', () => {
    const text = attestationParagraph({
      equipmentLabel: 'Truck 101 + Trailer 7',
      dateLabel: 'Sep 9, 2026',
      defectCount: 0,
      safe: true,
      priorReviewed: false,
    });
    expect(text).toContain('found no defects');
    expect(text).not.toContain('reviewed the last inspection');
    expect(text).not.toContain('396.13');
  });

  it('claims the review — and cites 396.13 — only when the gate was passed', () => {
    const text = attestationParagraph({
      equipmentLabel: 'Truck 101 + Trailer 7',
      dateLabel: 'Sep 9, 2026',
      defectCount: 2,
      safe: false,
      priorReviewed: true,
    });
    expect(text).toContain('reported the 2 defects listed');
    expect(text).toContain('I reviewed the last inspection report');
    expect(text).toContain('396.13');
    expect(text).toContain('NOT safe to operate');
  });
});

describe('the prior-report gate', () => {

  it('puts the carrier certification on screen for each state', () => {
    expect(certificationLine(defects[0])).toBe('Repaired · Replaced the lamp.');
    expect(certificationLine(defects[1])).toBe('Not yet certified by the shop');
    expect(
      certificationLine({ ...defects[1], status: 'DeferredSafe' })
    ).toBe('Repair not necessary — certified safe to operate');
    expect(
      certificationLine({ ...defects[0], resolutionNote: null })
    ).toBe('Repaired by the carrier');
  });

  it('"Confirm" writes nothing — a driver never clears a defect', () => {
    const answers = carryForwardAnswers({
      template: v2,
      defects,
      dispositions: defects.map((defect) => ({
        defectId: defect.id,
        disposition: 'Confirmed' as const,
      })),
      answers: {},
    });
    expect(answers).toEqual({});
  });

  it('"Still present" pre-fills today with the prior severity and a carried note', () => {
    const answers = carryForwardAnswers({
      template: v2,
      defects,
      dispositions: [
        { defectId: 'defect-repaired', disposition: 'Confirmed' },
        { defectId: 'defect-open', disposition: 'StillPresent' },
      ],
      answers: {},
    });
    expect(answers[answerKey('walk_around', 'suspension_frame')]).toEqual({
      result: 'Fail',
      severity: 'Minor',
      note: 'Carried forward: Weep at the airbag fitting.',
    });
    expect(answers[answerKey('walk_around', 'lights_reflectors')]).toBeUndefined();
  });

  it('drops a carried defect whose item no longer exists — v1 rows merged into v2', () => {
    const answers = carryForwardAnswers({
      template: v2,
      defects,
      dispositions: [{ defectId: 'defect-retired-item', disposition: 'StillPresent' }],
      answers: {},
    });
    // `approach/dot_numbers` is a v1 row that v2 dropped. Inventing a home for
    // it would put a Fail on an item the driver never looked at.
    expect(answers).toEqual({});
  });

  it('never overwrites an answer the driver already made this morning', () => {
    const existing: PtiAnswers = {
      [answerKey('walk_around', 'suspension_frame')]: {
        result: 'Pass',
        note: null,
        severity: null,
      },
    };
    const answers = carryForwardAnswers({
      template: v2,
      defects,
      dispositions: [{ defectId: 'defect-open', disposition: 'StillPresent' }],
      answers: existing,
    });
    // The gate runs BEFORE the walk, so "already answered" here means a
    // resumed draft — and the carry-forward is the newer, more specific fact.
    expect(answers[answerKey('walk_around', 'suspension_frame')].result).toBe('Fail');
  });

  it('falls back to the defect label when the prior report carried no note', () => {
    const answers = carryForwardAnswers({
      template: v2,
      defects: [{ ...defects[1], note: null }],
      dispositions: [{ defectId: 'defect-open', disposition: 'StillPresent' }],
      answers: {},
    });
    expect(answers[answerKey('walk_around', 'suspension_frame')].note).toBe(
      'Carried forward: Suspension, airbags and frame'
    );
  });
});


describe('F2 — a defect with no row on today\'s checklist cannot be carried', () => {
  it('trusts the server\'s own answer when it sends one', () => {
    const onList = { ...defects[0], onTodaysChecklist: true };
    const offList = { ...defects[0], onTodaysChecklist: false };
    expect(priorDefectOnTodaysChecklist(onList, v2)).toBe(true);
    // Even though `walk_around/lights_reflectors` IS on v2 — the server knows
    // things the client's cached template does not, and it wins.
    expect(priorDefectOnTodaysChecklist(offList, v2)).toBe(false);
  });

  it('falls back to the template lookup while the field is absent', () => {
    expect(priorDefectOnTodaysChecklist(defects[0], v2)).toBe(true);
    // `approach/dot_numbers` is a v1 row v2 dropped.
    expect(priorDefectOnTodaysChecklist(defects[2], v2)).toBe(false);
  });

  it('and every v1 defect is off a v2 checklist, which is the whole hazard', () => {
    for (const item of v1.sections.flatMap((section) =>
      section.items.map((entry) => ({ section, entry }))
    )) {
      expect(
        priorDefectOnTodaysChecklist(
          {
            ...defects[0],
            sectionKey: item.section.key,
            itemKey: item.entry.key,
            onTodaysChecklist: undefined,
          },
          v2
        )
      ).toBe(false);
    }
  });
});

describe('F3 — the submission\'s dispositions come from today\'s answers', () => {
  const entry = (
    defectId: string,
    disposition: 'Confirmed' | 'StillPresent',
    sectionKey: string,
    itemKey: string
  ) => ({ defectId, disposition, sectionKey, itemKey });

  it('demotes a StillPresent whose row the driver went on to clear', () => {
    // The exact sequence: the gate runs BEFORE the walk, so "still present"
    // is a claim about a row the driver had not yet looked at — and "All
    // clear" fills it Pass. Sending the stale claim earns a non-retryable
    // `invalid_prior_review` on a signed DVIR.
    const resolved = resolvePriorReviewForSubmission(
      {
        inspectionId: 'prior-1',
        dispositions: [
          entry('d1', 'StillPresent', 'walk_around', 'suspension_frame'),
        ],
      },
      {
        [answerKey('walk_around', 'suspension_frame')]: {
          result: 'Pass',
          note: null,
          severity: null,
        },
      }
    );
    expect(resolved.dispositions).toEqual([
      { defectId: 'd1', disposition: 'Confirmed' },
    ]);
  });

  it('promotes a Confirmed whose row the walk then failed', () => {
    const resolved = resolvePriorReviewForSubmission(
      {
        inspectionId: 'prior-1',
        dispositions: [entry('d1', 'Confirmed', 'walk_around', 'tires')],
      },
      {
        [answerKey('walk_around', 'tires')]: {
          result: 'Fail',
          note: 'still bald',
          severity: 'NeedsRepair',
        },
      }
    );
    expect(resolved.dispositions).toEqual([
      { defectId: 'd1', disposition: 'StillPresent' },
    ]);
  });

  it('treats an unanswered or N/A row as Confirmed, never as a contradiction', () => {
    const resolved = resolvePriorReviewForSubmission(
      {
        inspectionId: 'prior-1',
        dispositions: [
          entry('d1', 'StillPresent', 'walk_around', 'tires'),
          entry('d2', 'StillPresent', 'securement_height', 'tiedown_gear'),
        ],
      },
      {
        [answerKey('securement_height', 'tiedown_gear')]: {
          result: 'NA',
          note: null,
          severity: null,
        },
      }
    );
    expect(resolved.dispositions.every((d) => d.disposition === 'Confirmed')).toBe(true);
  });

  it('forces Confirmed for a legacy entry that carries no item address', () => {
    const resolved = resolvePriorReviewForSubmission(
      {
        inspectionId: 'prior-1',
        dispositions: [entry('legacy', 'StillPresent', '', '')],
      },
      {}
    );
    expect(resolved.dispositions).toEqual([
      { defectId: 'legacy', disposition: 'Confirmed' },
    ]);
  });

  it('keeps the inspection id and never leaks the local item address', () => {
    const resolved = resolvePriorReviewForSubmission(
      {
        inspectionId: 'prior-9',
        dispositions: [entry('d1', 'Confirmed', 'walk_around', 'tires')],
      },
      {}
    );
    expect(resolved.inspectionId).toBe('prior-9');
    expect(Object.keys(resolved.dispositions[0]).sort()).toEqual([
      'defectId',
      'disposition',
    ]);
  });
});

describe('F4 — only a closed zone row may be submitted', () => {
  it('drops a row the driver never closed', () => {
    expect(
      submittableZoneTimings([
        { zoneKey: 'a', enteredAt: '2026-09-09T11:00:00.000Z', clearedAt: '2026-09-09T11:00:20.000Z' },
        { zoneKey: 'b', enteredAt: '2026-09-09T11:01:00.000Z', clearedAt: null },
      ])
    ).toEqual([
      { zoneKey: 'a', enteredAt: '2026-09-09T11:00:00.000Z', clearedAt: '2026-09-09T11:00:20.000Z' },
    ]);
  });

  it('returns nothing when every row is still open', () => {
    expect(
      submittableZoneTimings([
        { zoneKey: 'a', enteredAt: '2026-09-09T11:00:00.000Z', clearedAt: null },
      ])
    ).toEqual([]);
  });

  it('a completed walk survives the filter untouched', () => {
    const zones = buildPtiZones(v2);
    let timings = [] as ReturnType<typeof recordZoneEntered>;
    for (const zone of zones) {
      timings = recordZoneEntered(timings, zone.key, '2026-09-09T11:00:00.000Z');
      timings = recordZoneCleared(timings, zone.key, '2026-09-09T11:00:20.000Z');
    }
    expect(submittableZoneTimings(timings)).toEqual(timings);
  });
});

describe('zone timings', () => {
  it('records entry once and closes it on the primary', () => {
    let timings = recordZoneEntered([], 'cab_running', '2026-09-09T11:00:00.000Z');
    timings = recordZoneCleared(timings, 'cab_running', '2026-09-09T11:00:31.000Z');
    expect(timings).toEqual([
      {
        zoneKey: 'cab_running',
        enteredAt: '2026-09-09T11:00:00.000Z',
        clearedAt: '2026-09-09T11:00:31.000Z',
      },
    ]);
  });

  it('re-entering a zone reopens it and KEEPS the original entry stamp', () => {
    let timings = recordZoneEntered([], 'cab_running', '2026-09-09T11:00:00.000Z');
    timings = recordZoneCleared(timings, 'cab_running', '2026-09-09T11:00:31.000Z');
    timings = recordZoneEntered(timings, 'cab_running', '2026-09-09T11:02:00.000Z');
    expect(timings).toEqual([
      {
        zoneKey: 'cab_running',
        enteredAt: '2026-09-09T11:00:00.000Z',
        clearedAt: null,
      },
    ]);
  });

  it('never writes a half row for a zone that was cleared without an entry', () => {
    const timings = recordZoneCleared([], 'decks_hydraulics', '2026-09-09T11:05:00.000Z');
    expect(timings).toEqual([
      {
        zoneKey: 'decks_hydraulics',
        enteredAt: '2026-09-09T11:05:00.000Z',
        clearedAt: '2026-09-09T11:05:00.000Z',
      },
    ]);
  });

  it('keeps one row per zone across a whole walk', () => {
    const zones = buildPtiZones(v2);
    let timings = [] as ReturnType<typeof recordZoneEntered>;
    for (const zone of zones) {
      timings = recordZoneEntered(timings, zone.key, '2026-09-09T11:00:00.000Z');
      timings = recordZoneCleared(timings, zone.key, '2026-09-09T11:00:20.000Z');
    }
    expect(timings).toHaveLength(zones.length);
    expect(timings.every((timing) => timing.clearedAt !== null)).toBe(true);
  });
});
