import { describe, expect, it } from 'vitest';
import {
  classifyEvidence,
  evidenceRejectionMessage,
  MIN_EVIDENCE_BYTES,
} from './evidence-integrity';

const usable = { bytes: 240_000, digest: 'aaa', angle: 'front' as string | null };

describe('evidence integrity', () => {
  it('accepts a normal capture', () => {
    expect(classifyEvidence(usable, [])).toBeNull();
  });

  it('refuses a file that could not be read back', () => {
    expect(classifyEvidence({ ...usable, digest: null }, [])).toBe('unreadable');
  });

  it('refuses a zero-byte write', () => {
    expect(classifyEvidence({ ...usable, bytes: 0 }, [])).toBe('empty');
  });

  it('refuses a capture that stopped short of a real photo', () => {
    expect(classifyEvidence({ ...usable, bytes: MIN_EVIDENCE_BYTES - 1 }, [])).toBe(
      'truncated'
    );
  });

  it('refuses a byte-identical recapture of a required slot', () => {
    const existing = [{ digest: 'aaa', angle: 'rear' }];
    expect(classifyEvidence(usable, existing)).toBe('duplicate');
  });

  it('accepts a different photo for a slot already covered by another', () => {
    const existing = [{ digest: 'bbb', angle: 'rear' }];
    expect(classifyEvidence(usable, existing)).toBeNull();
  });

  it('allows a supplemental photo to repeat, since it fills no required slot', () => {
    const existing = [{ digest: 'aaa', angle: 'front' }];
    expect(classifyEvidence({ ...usable, angle: null }, existing)).toBeNull();
  });

  it('never matches legacy records that carry no digest', () => {
    const existing = [{ digest: null, angle: 'front' }];
    expect(classifyEvidence({ ...usable, digest: null }, existing)).toBe(
      'unreadable'
    );
    expect(classifyEvidence(usable, existing)).toBeNull();
  });

  it('tells the driver what to do about each rejection', () => {
    for (const rejection of [
      'unreadable',
      'empty',
      'truncated',
      'duplicate',
    ] as const) {
      expect(evidenceRejectionMessage(rejection)).toMatch(/Take a?\s?new|Take it again/);
    }
  });
});
