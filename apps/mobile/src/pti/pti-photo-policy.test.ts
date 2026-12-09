import { describe, expect, it } from 'vitest';
import { answerKey, type PtiAnswers, type PtiTemplateSection } from './pti-domain';
import { missingPtiPhotoKeys } from './pti-photo-policy';
import { carryForwardAnswers } from './pti-zone-contract';
import { defects, v2 } from './pti-zone-fixtures';

describe('required PTI defect evidence', () => {
  it('requires a separately addressed photo for every Fail in the real v2 template', () => {
    const checks = v2.sections.flatMap((section) => section.items.map((item) => ({
      sectionKey: section.key, itemKey: item.key,
    })));
    const answers: PtiAnswers = Object.fromEntries(checks.map((check) => [
      answerKey(check.sectionKey, check.itemKey), { result: 'Fail', severity: 'NeedsRepair', note: 'Observed defect.' },
    ]));
    const photos = checks.slice(1).map((check, index) => ({ ...check, localUri: `file:///evidence-${index}.jpg` }));
    expect(missingPtiPhotoKeys(v2.sections, answers, photos, true)).toEqual([
      answerKey(checks[0].sectionKey, checks[0].itemKey),
    ]);
    expect(missingPtiPhotoKeys(v2.sections, answers, [
      ...photos, { ...checks[0], localUri: 'file:///last-evidence.jpg' },
    ], true)).toEqual([]);
  });

  it('a photo for the same item name in another section cannot satisfy a defect', () => {
    const sections: PtiTemplateSection[] = ['tractor', 'trailer'].map((key) => ({
      key, label: key, items: [{ key: 'tires', label: 'Tires', critical: false }],
    }));
    const answers: PtiAnswers = {
      'tractor::tires': { result: 'Fail', severity: 'Minor', note: 'Worn tread.' },
      'trailer::tires': { result: 'Fail', severity: 'Minor', note: 'Cut sidewall.' },
    };
    expect(missingPtiPhotoKeys(sections, answers, [
      { sectionKey: 'tractor', itemKey: 'tires', localUri: 'file:///tractor-tire.jpg' },
    ], true)).toEqual(['trailer::tires']);
  });

  it('does not exempt a carried-forward defect from today’s photo requirement', () => {
    const carried = defects.find((defect) => defect.id === 'defect-open')!;
    const answers = carryForwardAnswers({
      template: v2, defects, answers: {},
      dispositions: [{ defectId: carried.id, disposition: 'StillPresent' }],
    });
    const key = answerKey(carried.sectionKey, carried.itemKey);
    expect(answers[key]?.note).toContain('Carried forward');
    expect(missingPtiPhotoKeys(v2.sections, answers, [], true)).toEqual([key]);
    expect(missingPtiPhotoKeys(v2.sections, answers, [{
      sectionKey: carried.sectionKey, itemKey: carried.itemKey, localUri: 'file:///today.jpg',
    }], true)).toEqual([]);
  });

  it('Pass, NA and unanswered checks do not create a photo requirement', () => {
    const section = v2.sections[0];
    const answers: PtiAnswers = {
      [answerKey(section.key, section.items[0].key)]: { result: 'Pass', note: null, severity: null },
      [answerKey(section.key, section.items[1].key)]: { result: 'NA', note: null, severity: null },
    };
    expect(missingPtiPhotoKeys(v2.sections, answers, [], true)).toEqual([]);
  });

  it('policy OFF preserves optional evidence, while an empty URI cannot satisfy policy ON', () => {
    const section = v2.sections[0];
    const item = section.items[0];
    const key = answerKey(section.key, item.key);
    const answers: PtiAnswers = { [key]: { result: 'Fail', severity: 'OutOfService', note: 'No air pressure.' } };
    const empty = [{ sectionKey: section.key, itemKey: item.key, localUri: '' }];
    expect(missingPtiPhotoKeys(v2.sections, answers, empty, false)).toEqual([]);
    expect(missingPtiPhotoKeys(v2.sections, answers, empty, true)).toEqual([key]);
  });
});
