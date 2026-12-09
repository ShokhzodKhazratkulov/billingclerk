import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  missingAnglesFromDetail,
  refusalCopyFor,
  refusalDirection,
  refusalStatesFromDetail,
} from './refusal';

describe('refusalCopyFor', () => {
  it('owns a driver sentence for every refusal reason the workflow route can return', () => {
    for (const reason of [
      'inspection_missing',
      'inspection_unsigned',
      'insufficient_evidence',
      'all_vehicles_waived',
      'cod_unresolved',
      'trip_owned',
      'invalid_state',
    ]) {
      const copy = refusalCopyFor(reason, null);
      expect(copy, reason).not.toBeNull();
      // A headline is a sentence, never wire vocabulary.
      expect(copy?.headline).not.toMatch(/[A-Z][a-z]+[A-Z]/);
      expect(copy?.headline).not.toMatch(/_/);
    }
  });

  it('answers null for a reason this build has no copy for', () => {
    expect(refusalCopyFor('something_new', null)).toBeNull();
    expect(refusalCopyFor(null, null)).toBeNull();
  });
});

/**
 * C-44: a refusal classified by NAME when only its DIRECTION decides whether a
 * retry can help. `invalid_state` is the whole class in one reason code.
 */
describe('invalid_state, which is two refusals wearing one name', () => {
  const detail = (actualState: string, expectedState: string) => ({
    error: `Complete the ${expectedState} step before continuing.`,
    reason: 'invalid_state',
    actualState,
    expectedState,
  });

  it('AHEAD: the load really did move past this step, and nobody here can act', () => {
    const copy = refusalCopyFor(
      'invalid_state',
      detail('DeliveryInspected', 'DeliveryArrived')
    );
    expect(copy?.headline).toBe('This load already moved past this step');
    expect(copy?.audience).toBe('waiting');
  });

  it('BEHIND: an earlier command has not sent yet, and the driver is the one who can move it', () => {
    const copy = refusalCopyFor(
      'invalid_state',
      detail('PickupArrived', 'DeliveryArrived')
    );
    expect(copy?.headline).toBe(
      'This step is waiting on an earlier one to finish sending'
    );
    expect(copy?.audience).toBe('driver-acts');
  });

  it('never claims another device except when the load is genuinely AHEAD', () => {
    // The measured defect: one install, one simulator, a plain relaunch — and
    // the driver was told "This load moved on another device" about their own
    // queued command (smoke 2026-09-08 finding 20).
    for (const payload of [
      null,
      {},
      detail('PickupArrived', 'DeliveryArrived'),
      detail('Cancelled', 'DeliveryArrived'),
      detail('DeliveryArrived', 'DeliveryArrived'),
      detail('not-a-state', 'DeliveryArrived'),
    ]) {
      const copy = refusalCopyFor('invalid_state', payload);
      expect(copy?.headline, JSON.stringify(payload)).not.toMatch(/device/i);
      expect(copy?.audience, JSON.stringify(payload)).toBe('driver-acts');
    }
  });

  it('is absent from the static reason table, so no lookup can answer it alone', () => {
    const source = readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), 'refusal.ts'),
      'utf8'
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const table = source.slice(
      source.indexOf('const REFUSAL_COPY'),
      source.indexOf('const INVALID_STATE_COPY')
    );
    expect(table).not.toMatch(/invalid_state/);
  });
});

describe('refusalDirection', () => {
  it('places a state past the requirement as ahead and one short of it as behind', () => {
    expect(
      refusalDirection({ actualState: 'InTransit', expectedState: 'Acknowledged' })
    ).toBe('ahead');
    expect(
      refusalDirection({ actualState: 'Acknowledged', expectedState: 'InTransit' })
    ).toBe('behind');
  });

  it('refuses to place Cancelled, an equal reading, or a missing state', () => {
    // Cancelled is off the chain (ordinal -1) and is never "past" anything.
    expect(
      refusalDirection({ actualState: 'Cancelled', expectedState: 'InTransit' })
    ).toBe('unplaceable');
    expect(
      refusalDirection({ actualState: 'InTransit', expectedState: 'Cancelled' })
    ).toBe('unplaceable');
    // Equal is a contradiction: the command would have been valid.
    expect(
      refusalDirection({ actualState: 'InTransit', expectedState: 'InTransit' })
    ).toBe('unplaceable');
    expect(
      refusalDirection({ actualState: null, expectedState: 'InTransit' })
    ).toBe('unplaceable');
  });
});

describe('refusalStatesFromDetail', () => {
  it('reads both states off the stored payload and rejects anything unrecognized', () => {
    expect(
      refusalStatesFromDetail({
        actualState: 'InTransit',
        expectedState: 'DeliveryArrived',
      })
    ).toEqual({ actualState: 'InTransit', expectedState: 'DeliveryArrived' });
    // `detail` is stored verbatim from the wire and survives a relaunch, so it
    // may be anything at all — an unknown name is null, never a guess.
    expect(refusalStatesFromDetail({ actualState: 'Teleported' })).toEqual({
      actualState: null,
      expectedState: null,
    });
    expect(refusalStatesFromDetail('nonsense')).toEqual({
      actualState: null,
      expectedState: null,
    });
    expect(refusalStatesFromDetail(null)).toEqual({
      actualState: null,
      expectedState: null,
    });
  });
});

describe('missingAnglesFromDetail', () => {
  it('keeps only the string entries of a missingAngles array', () => {
    expect(missingAnglesFromDetail({ missingAngles: ['front', 7] })).toEqual([
      'front',
    ]);
    expect(missingAnglesFromDetail({ missingAngles: 'front' })).toEqual([]);
    expect(missingAnglesFromDetail(undefined)).toEqual([]);
  });
});
