import { describe, expect, it } from 'vitest';
import type { StopAccountability } from '@/domain/stop';
import {
  STOP_WORKSPACE_COPY,
  stopAccountabilitySentence,
  stopIdentityMeta,
} from './stop-workspace-copy';

/**
 * The Stop Workspace COPY module — the sentences themselves, without a load.
 *
 * Split out of `stop-workspace-contract.test.ts` when that suite reached the
 * 600-line ceiling (AGENTS.md: split, never bump). What lives here is what
 * needs no `MobileLoad` fixture to assert: the one sync sentence, the identity
 * meta line, and the two copy rules the slop wave fixed. The model WIRING of
 * the same fields stays in the contract suite, where the fixtures are.
 */
function accountability(
  overrides: Partial<StopAccountability> = {}
): StopAccountability {
  return {
    confirmed: 0,
    locallyAccounted: 0,
    waived: 0,
    total: 1,
    awaiting: [],
    ...overrides,
  };
}

describe('the ONE sync sentence (D1-1)', () => {
  it('says only the office when this device is holding nothing', () => {
    expect(stopAccountabilitySentence(accountability(), 'iPhone')).toBe(
      '0 of 1 confirmed by the office'
    );
  });

  it('adds this device as a SECOND CLAUSE, never as a sum', () => {
    // The whole reason `stopAccountability` refuses to add these two numbers:
    // one is the server's word and one is this phone's. "1 of 1" would claim
    // a confirmation the app does not have.
    const line = stopAccountabilitySentence(
      accountability({ locallyAccounted: 1 }),
      'iPhone'
    );
    expect(line).toBe('0 of 1 confirmed by the office · 1 saved on this iPhone');
    expect(line).not.toContain('1 of 1');
  });

  it('keeps an office release in a clause of its own', () => {
    expect(
      stopAccountabilitySentence(
        accountability({ confirmed: 1, locallyAccounted: 1, waived: 1, total: 3 }),
        'device'
      )
    ).toBe(
      '1 of 3 confirmed by the office · 1 saved on this device · 1 released by dispatch'
    );
  });

  it('takes the device noun from the caller, never from a native import', () => {
    // `platformDeviceName` reads `Platform.OS`; importing it into this module
    // would drag a native module into the node run these tests are (C-35).
    expect(
      stopAccountabilitySentence(accountability({ locallyAccounted: 1 }), 'device')
    ).toContain('saved on this device');
  });
});

describe('the identity header meta (D1-2)', () => {
  it('reads the date as meta text, ahead of the address', () => {
    // Never a badge: a date is not a status and blue is the action signal.
    expect(
      stopIdentityMeta({ dayLabel: 'Jul 25', addressLine: '2150 Capital Blvd' })
    ).toBe('Jul 25 · 2150 Capital Blvd');
  });

  it('renders nothing at all rather than a stray separator', () => {
    expect(stopIdentityMeta({ dayLabel: 'Jul 25', addressLine: null })).toBe(
      'Jul 25'
    );
    expect(stopIdentityMeta({ dayLabel: '', addressLine: null })).toBeUndefined();
  });
});

describe('the row words carry no custody qualifier (D1-1)', () => {
  it('states one state WORD, with no device noun hanging off it', () => {
    expect(STOP_WORKSPACE_COPY.onDevice).toBe('Not sent');
    expect(STOP_WORKSPACE_COPY.reportedOnDevice).not.toMatch(/iPhone|device/);
  });

  it('keeps the photo COUNT, and drops "on this iPhone" from it', () => {
    // The count is why "my photos are gone" stopped being reported for
    // evidence sitting right there; the qualifier was the fourth narration of
    // the header line.
    expect(STOP_WORKSPACE_COPY.photos(8, 8)).toBe('8 of 8 photos');
  });

  it('draws a VIN fragment as a fragment, and spaces it for VoiceOver', () => {
    expect(STOP_WORKSPACE_COPY.vin('R10482')).toBe('VIN …R10482');
    expect(STOP_WORKSPACE_COPY.vinAccessibility('R10482')).toBe(
      'VIN ending R 1 0 4 8 2'
    );
  });
});
