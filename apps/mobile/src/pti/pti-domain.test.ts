import { describe, expect, it } from 'vitest';
import {
  allTemplateItems,
  answerKey,
  blockingAnswerKeys,
  canSubmitChecklist,
  confirmSectionClear,
  defectSummary,
  durationSeconds,
  formatDurationLabel,
  generateClientMutationId,
  isAnswerValid,
  isSafeToOperate,
  isSubSixtySeconds,
  overallProgress,
  parseOdometerInput,
  sectionProgress,
  toSubmissionItems,
  type PtiAnswers,
  type PtiTemplate,
} from './pti-domain';

const template: PtiTemplate = {
  id: 'template-1',
  equipmentType: 'car-hauler',
  name: 'Standard pre-trip',
  version: 1,
  sections: [
    {
      key: 'exterior',
      label: 'Exterior',
      items: [
        { key: 'tires', label: 'Tires', critical: true },
        { key: 'lights', label: 'Lights', critical: false },
      ],
    },
    {
      key: 'cab',
      label: 'Cab',
      items: [{ key: 'brakes', label: 'Brakes', critical: true }],
    },
  ],
};

function pass(): PtiAnswers[string] {
  return { result: 'Pass', note: null, severity: null };
}

describe('allTemplateItems', () => {
  it('flattens every section into section+item pairs in order', () => {
    const flat = allTemplateItems(template);
    expect(flat.map(({ item }) => item.key)).toEqual(['tires', 'lights', 'brakes']);
  });
});

describe('sectionProgress / overallProgress', () => {
  it('counts answered items per section and overall', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: pass(),
    };
    expect(sectionProgress(template.sections[0], answers)).toEqual({
      answered: 1,
      total: 2,
      complete: false,
    });
    expect(sectionProgress(template.sections[1], answers)).toEqual({
      answered: 0,
      total: 1,
      complete: false,
    });
    expect(overallProgress(template, answers)).toEqual({ answered: 1, total: 3 });
  });

  it('marks a section complete only when every item is answered', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: pass(),
      [answerKey('exterior', 'lights')]: pass(),
    };
    expect(sectionProgress(template.sections[0], answers).complete).toBe(true);
  });
});

describe('isAnswerValid / canSubmitChecklist', () => {
  it('requires every item to be answered', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: pass(),
      [answerKey('exterior', 'lights')]: pass(),
    };
    expect(canSubmitChecklist(template, answers)).toBe(false);
  });

  it('THE CORE RULE: a critical Fail requires both a note and OutOfService', () => {
    const criticalItem = template.sections[0].items[0];
    expect(
      isAnswerValid(criticalItem, { result: 'Fail', note: null, severity: 'Minor' })
    ).toBe(false);
    expect(
      isAnswerValid(criticalItem, { result: 'Fail', note: '   ', severity: 'Minor' })
    ).toBe(false);
    expect(
      isAnswerValid(criticalItem, {
        result: 'Fail',
        note: 'Cracked sidewall',
        severity: 'Minor',
      })
    ).toBe(false);
    expect(
      isAnswerValid(criticalItem, {
        result: 'Fail',
        note: 'Cracked sidewall',
        severity: 'OutOfService',
      })
    ).toBe(true);
  });

  it('does not require a note for a Fail on a non-critical item', () => {
    const nonCriticalItem = template.sections[0].items[1];
    expect(
      isAnswerValid(nonCriticalItem, { result: 'Fail', note: null, severity: null })
    ).toBe(true);
  });

  it('does not require a note for a Pass or NA on a critical item', () => {
    const criticalItem = template.sections[0].items[0];
    expect(isAnswerValid(criticalItem, pass())).toBe(true);
    expect(
      isAnswerValid(criticalItem, { result: 'NA', note: null, severity: null })
    ).toBe(true);
  });

  it('canSubmitChecklist is true only once every item has a valid answer', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: {
        result: 'Fail',
        note: 'Cracked sidewall',
        severity: 'OutOfService',
      },
      [answerKey('exterior', 'lights')]: pass(),
      [answerKey('cab', 'brakes')]: pass(),
    };
    expect(canSubmitChecklist(template, answers)).toBe(true);
  });

  it('blockingAnswerKeys names exactly what is missing', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: { result: 'Fail', note: null, severity: null },
      [answerKey('exterior', 'lights')]: pass(),
    };
    expect(blockingAnswerKeys(template, answers)).toEqual([
      answerKey('exterior', 'tires'),
      answerKey('cab', 'brakes'),
    ]);
  });
});

describe('defectSummary / isSafeToOperate', () => {
  it('defaults missing severity by criticality', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: { result: 'Fail', note: 'x', severity: null },
      [answerKey('exterior', 'lights')]: { result: 'Fail', note: null, severity: null },
      [answerKey('cab', 'brakes')]: { result: 'Fail', note: 'y', severity: 'OutOfService' },
    };
    expect(defectSummary(template, answers)).toEqual({
      minor: 0,
      needsRepair: 1,
      outOfService: 2,
      total: 3,
      hasDefects: true,
      hasOutOfService: true,
    });
  });

  it('ignores Pass and NA results entirely', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: pass(),
      [answerKey('exterior', 'lights')]: { result: 'NA', note: null, severity: null },
      [answerKey('cab', 'brakes')]: pass(),
    };
    expect(defectSummary(template, answers)).toEqual({
      minor: 0,
      needsRepair: 0,
      outOfService: 0,
      total: 0,
      hasDefects: false,
      hasOutOfService: false,
    });
  });

  it('THE SAFETY RULE: any OutOfService defect flips safe-to-operate off', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: {
        result: 'Fail',
        note: 'x',
        severity: 'NeedsRepair',
      },
    };
    expect(isSafeToOperate(template, answers)).toBe(true);
    answers[answerKey('cab', 'brakes')] = {
      result: 'Fail',
      note: 'y',
      severity: 'OutOfService',
    };
    expect(isSafeToOperate(template, answers)).toBe(false);
  });
});

describe('confirmSectionClear', () => {
  it('fills only unanswered checks with Pass and preserves reported defects', () => {
    const existing: PtiAnswers = {
      [answerKey('exterior', 'tires')]: {
        result: 'Fail',
        note: 'Cracked sidewall',
        severity: 'OutOfService',
      },
    };
    const next = confirmSectionClear(template.sections[0], existing);
    expect(next[answerKey('exterior', 'tires')]).toEqual(existing[answerKey('exterior', 'tires')]);
    expect(next[answerKey('exterior', 'lights')]).toEqual(pass());
    expect(existing[answerKey('exterior', 'lights')]).toBeUndefined();
  });
});

describe('toSubmissionItems', () => {
  it('omits blank note and non-Fail severity, and trims a present note', () => {
    const answers: PtiAnswers = {
      [answerKey('exterior', 'tires')]: {
        result: 'Fail',
        note: '  Cracked sidewall  ',
        severity: 'NeedsRepair',
      },
      [answerKey('exterior', 'lights')]: pass(),
      [answerKey('cab', 'brakes')]: { result: 'NA', note: null, severity: null },
    };
    expect(toSubmissionItems(template, answers)).toEqual([
      {
        sectionKey: 'exterior',
        itemKey: 'tires',
        result: 'Fail',
        note: 'Cracked sidewall',
        severity: 'NeedsRepair',
      },
      { sectionKey: 'exterior', itemKey: 'lights', result: 'Pass' },
      { sectionKey: 'cab', itemKey: 'brakes', result: 'NA' },
    ]);
  });

  it('throws rather than silently submitting a missing answer', () => {
    expect(() => toSubmissionItems(template, {})).toThrow(/no answer/);
  });
});

describe('durationSeconds / isSubSixtySeconds / formatDurationLabel', () => {
  it('computes whole seconds between two timestamps', () => {
    expect(
      durationSeconds('2026-08-05T12:00:00.000Z', '2026-08-05T12:02:30.000Z')
    ).toBe(150);
  });

  it('never returns negative — a clock skew is clamped to zero', () => {
    expect(
      durationSeconds('2026-08-05T12:02:30.000Z', '2026-08-05T12:00:00.000Z')
    ).toBe(0);
  });

  it('returns zero for unparseable timestamps rather than throwing', () => {
    expect(durationSeconds('not-a-date', '2026-08-05T12:00:00.000Z')).toBe(0);
  });

  it('THE SUB-60S RULE: exactly the compliance-nudge boundary', () => {
    expect(isSubSixtySeconds(59)).toBe(true);
    expect(isSubSixtySeconds(60)).toBe(false);
  });

  it('formats a duration label', () => {
    expect(formatDurationLabel(45)).toBe('45s');
    expect(formatDurationLabel(60)).toBe('1m');
    expect(formatDurationLabel(125)).toBe('2m 5s');
  });
});

describe('parseOdometerInput', () => {
  it('treats blank input as "not provided"', () => {
    expect(parseOdometerInput('')).toBeNull();
    expect(parseOdometerInput('   ')).toBeNull();
  });

  it('parses a valid whole number', () => {
    expect(parseOdometerInput('84210')).toBe(84210);
  });

  it('rejects non-numeric input rather than coercing it', () => {
    expect(() => parseOdometerInput('84,210')).toThrow('whole number');
    expect(() => parseOdometerInput('-5')).toThrow('whole number');
    expect(() => parseOdometerInput('4.5')).toThrow('whole number');
  });

  it('enforces the server bound of 0-2,000,000', () => {
    expect(() => parseOdometerInput('2000001')).toThrow('between 0 and 2,000,000');
    expect(parseOdometerInput('2000000')).toBe(2_000_000);
    expect(parseOdometerInput('0')).toBe(0);
  });
});

describe('generateClientMutationId', () => {
  it('matches the server contract: 8-120 chars of [A-Za-z0-9._:-]', () => {
    const id = generateClientMutationId('pti');
    expect(id.length).toBeGreaterThanOrEqual(8);
    expect(id.length).toBeLessThanOrEqual(120);
    expect(id).toMatch(/^[A-Za-z0-9._:-]+$/);
  });

  it('is unique across calls — this is the exactly-once identity', () => {
    const ids = new Set(Array.from({ length: 50 }, () => generateClientMutationId('pti')));
    expect(ids.size).toBe(50);
  });
});
