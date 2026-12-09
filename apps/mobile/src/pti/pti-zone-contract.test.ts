import { describe, expect, it } from 'vitest';
import {
  answerKey,
  type PtiAnswers,
  type PtiTemplate,
} from './pti-domain';
import {
  buildPtiZones,
  clearZoneAnswers,
  notApplicableZoneAnswers,
  ptiCheckCountLabel,
  ptiRowState,
  ptiZoneState,
  severityWord,
  walkPrimaryLabel,
  zoneSkipLabel,
  zoneStepperAccessibilityLabel,
  zoneStepperLabel,
} from './pti-zone-contract';
import { v1, v2 } from './pti-zone-fixtures';

/**
 * THE WALK ITSELF: which zones exist and in what order, what one row says, and
 * what the screen's single primary is labelled. No renderer required — that is
 * the point (`pti-domain.ts`'s own preamble).
 *
 * The v2 case runs against the REAL frozen seed, not a hand-written fixture:
 * the thing that can break the walk is the actual template content losing its
 * `walkOrder` or its `help`, and a fixture that always carries them would never
 * notice. The verdict, attestation, prior-review and telemetry halves live in
 * `pti-zone-verdict.test.ts`.
 */

describe('buildPtiZones', () => {
  it('orders a v2 template by walkOrder and numbers the zones from 1', () => {
    const zones = buildPtiZones(v2);
    expect(zones.map((zone) => zone.position)).toEqual([1, 2, 3, 4, 5]);
    expect(zones[0].key).toBe('cab_running');
    expect(zones.at(-1)?.key).toBe('securement_height');
    // The one thing the zone order is FOR: it must follow walkOrder, not the
    // order the sections happen to sit in the array.
    const walkOrders = zones.map((zone) => zone.section.walkOrder);
    expect(walkOrders).toEqual([...walkOrders].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });

  it('sorts by walkOrder even when the sections arrive shuffled', () => {
    const shuffled: PtiTemplate = {
      ...v2,
      sections: [...v2.sections].reverse(),
    };
    expect(buildPtiZones(shuffled).map((zone) => zone.key)).toEqual(
      buildPtiZones(v2).map((zone) => zone.key)
    );
  });

  it('falls back to template order for a v1 template — the walk still renders', () => {
    const zones = buildPtiZones(v1);
    expect(zones.map((zone) => zone.key)).toEqual(['approach', 'brakes']);
    expect(zones.map((zone) => zone.position)).toEqual([1, 2]);
    expect(zones.every((zone) => zone.conditional === null)).toBe(true);
  });

  it('never partially reorders a mixed template — one missing walkOrder means template order', () => {
    const mixed: PtiTemplate = {
      ...v2,
      sections: v2.sections.map((section, index) =>
        index === 2 ? { ...section, walkOrder: undefined } : section
      ),
    };
    expect(buildPtiZones(mixed).map((zone) => zone.key)).toEqual(
      mixed.sections.map((section) => section.key)
    );
  });

  it('marks the loaded zone conditional, and only that one', () => {
    const zones = buildPtiZones(v2);
    const conditional = zones.filter((zone) => zone.conditional !== null);
    expect(conditional).toHaveLength(1);
    expect(conditional[0].key).toBe('securement_height');
    expect(conditional[0].conditional).toBe('loaded');
    expect(zoneSkipLabel('loaded')).toBe('Not applicable — bobtail / empty');
  });

  it('every v2 item carries the one-line help the row renders', () => {
    for (const zone of buildPtiZones(v2)) {
      for (const item of zone.items) {
        expect(item.help, `${zone.key}/${item.key}`).toBeTruthy();
      }
    }
  });
});

describe('ptiRowState — what one row says', () => {
  it('says nothing at all while the row is untouched', () => {
    expect(ptiRowState(undefined)).toEqual({
      tone: 'neutral',
      statusWord: null,
      hasDefect: false,
    });
  });

  it('a cleared row is quiet, never green', () => {
    expect(ptiRowState({ result: 'Pass', note: null, severity: null })).toEqual({
      tone: 'neutral',
      statusWord: 'Clear',
      hasDefect: false,
    });
  });

  it('a defect names its severity in the danger tone', () => {
    expect(
      ptiRowState({ result: 'Fail', note: 'leaking', severity: 'NeedsRepair' })
    ).toEqual({
      tone: 'danger',
      statusWord: 'Defect · Needs repair',
      hasDefect: true,
    });
    expect(severityWord('OutOfService')).toBe('Out of service');
  });

  it('an N/A row is not a defect', () => {
    expect(ptiRowState({ result: 'NA', note: null, severity: null })).toEqual({
      tone: 'neutral',
      statusWord: 'Not applicable',
      hasDefect: false,
    });
  });
});

describe('"All clear" expansion and the zone state', () => {
  it('fills only UNTOUCHED rows with Pass and keeps every decision made', () => {
    const zone = buildPtiZones(v2)[0];
    const defect = answerKey(zone.key, zone.items[1].key);
    const before: PtiAnswers = {
      [defect]: { result: 'Fail', note: 'weeping', severity: 'NeedsRepair' },
    };
    const after = clearZoneAnswers(zone, before);
    expect(after[defect]).toEqual(before[defect]);
    for (const item of zone.items) {
      expect(after[answerKey(zone.key, item.key)]).toBeDefined();
    }
    expect(ptiZoneState(zone, after)).toMatchObject({
      answered: zone.items.length,
      total: zone.items.length,
      defectCount: 1,
      complete: true,
      notApplicable: false,
    });
  });

  it('counts out-of-service defects separately, defaulting a critical Fail to OOS', () => {
    const zone = buildPtiZones(v2)[0];
    const critical = zone.items.find((item) => item.critical);
    expect(critical).toBeDefined();
    const answers: PtiAnswers = {
      [answerKey(zone.key, critical!.key)]: {
        result: 'Fail',
        note: 'no build',
        severity: null,
      },
    };
    expect(ptiZoneState(zone, answers)).toMatchObject({
      defectCount: 1,
      outOfServiceCount: 1,
    });
  });

  it('"Not applicable" marks the WHOLE zone, overwriting rows already answered', () => {
    const zone = buildPtiZones(v2).find((candidate) => candidate.conditional)!;
    const first = answerKey(zone.key, zone.items[0].key);
    const answers = notApplicableZoneAnswers(zone, {
      [first]: { result: 'Fail', note: 'cut strap', severity: 'OutOfService' },
    });
    expect(Object.values(answers).every((answer) => answer.result === 'NA')).toBe(true);
    expect(ptiZoneState(zone, answers)).toMatchObject({
      notApplicable: true,
      defectCount: 0,
      complete: true,
    });
  });
});

describe('the one primary and the stepper', () => {
  it('claims the zone is clear only when nothing was reported', () => {
    expect(walkPrimaryLabel({ isLastZone: false, defectCount: 0 })).toBe(
      'All clear — next zone'
    );
  });

  it('stops claiming anything once a defect exists, and counts them', () => {
    expect(walkPrimaryLabel({ isLastZone: false, defectCount: 1 })).toBe(
      'Continue · 1 defect'
    );
    expect(walkPrimaryLabel({ isLastZone: false, defectCount: 3 })).toBe(
      'Continue · 3 defects'
    );
  });

  it('never claims "all clear" for a zone the driver declared not applicable', () => {
    expect(
      walkPrimaryLabel({ isLastZone: false, defectCount: 0, notApplicable: true })
    ).toBe('Continue');
  });

  it('ends the walk at the signature, defects or not', () => {
    expect(walkPrimaryLabel({ isLastZone: true, defectCount: 0 })).toBe('Review & sign');
    expect(walkPrimaryLabel({ isLastZone: true, defectCount: 2 })).toBe('Review & sign');
  });

  it('is determinate, and says so to VoiceOver', () => {
    const zone = buildPtiZones(v2)[1];
    expect(zoneStepperLabel(zone, 5)).toBe('Zone 2 of 5 · Front & engine bay');
    expect(zoneStepperAccessibilityLabel(zone, 5)).toBe(
      'Zone 2 of 5, Front & engine bay'
    );
  });

  it('counts the checks the template actually has, on either generation', () => {
    expect(ptiCheckCountLabel(v2)).toBe('19 checks · about 2 min');
    expect(ptiCheckCountLabel(v1)).toBe('3 checks · about 2 min');
  });
});

