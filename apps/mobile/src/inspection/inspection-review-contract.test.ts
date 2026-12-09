import { describe, expect, it } from 'vitest';
import {
  evidenceTilePresentation,
  evidenceTilePresentationFor,
  isSupersededEvidence,
  REQUIRED_PHOTO_COUNT,
  requiredPhotoCoverage,
  reviewConditionClaim,
  reviewConditionClaimLine,
  reviewSummaryLine,
  signedAtLabel,
  stepReadiness,
  syncActionOffered,
  syncActionStatus,
  syncBannerPresentation,
  syncButtonLabel,
  missingSignatureMessage,
} from './inspection-review-contract';
import type { SignatureRole } from './store-types';

describe('reviewSummaryLine — the one flat line', () => {
  it('is neutral with no signWarning, whatever the counts', () => {
    expect(
      reviewSummaryLine({
        photoCount: 8,
        photoTotal: 8,
        markCount: 0,
        syncedCount: 0,
        signWarning: null,
      })
    ).toEqual({ tone: 'neutral', text: '8 of 8 photos · 0 condition marks · 0 synced' });
  });

  it('turns amber ONLY off signWarning — never off the counts themselves', () => {
    // Zero synced, zero marks: exactly the state the old card colored amber
    // by reading the counts. This line must not rediscover that rule.
    expect(
      reviewSummaryLine({
        photoCount: 8,
        photoTotal: 8,
        markCount: 0,
        syncedCount: 0,
        signWarning: null,
      }).tone
    ).toBe('neutral');
    expect(
      reviewSummaryLine({
        photoCount: 8,
        photoTotal: 8,
        markCount: 3,
        syncedCount: 8,
        signWarning: 'Capture every required photo before signing.',
      }).tone
    ).toBe('attention');
  });

  it('pluralizes "condition mark" only, never "photos" or "synced"', () => {
    expect(
      reviewSummaryLine({
        photoCount: 1,
        photoTotal: 8,
        markCount: 1,
        syncedCount: 1,
        signWarning: null,
      }).text
    ).toBe('1 of 8 photos · 1 condition mark · 1 synced');
  });
});

describe('requiredPhotoCoverage — required slots covered, never a raw row count (M-26)', () => {
  it('counts one required angle once, however many times it was shot', () => {
    // A re-pick into an already-covered angle appends a new row rather than
    // replacing the old one; the tally must not read this as two photos.
    expect(
      requiredPhotoCoverage([
        { angle: 'front' },
        { angle: 'rear' },
        { angle: 'rear' },
      ])
    ).toBe(2);
  });

  it('never counts an angle-less extra (a close-up) toward the required total', () => {
    expect(requiredPhotoCoverage([{ angle: 'front' }, { angle: null }])).toBe(1);
  });

  it('ignores an angle this build does not recognize as required', () => {
    expect(
      requiredPhotoCoverage([{ angle: 'front' }, { angle: 'not-a-real-angle' }])
    ).toBe(1);
  });

  it('reaches REQUIRED_PHOTO_COUNT exactly once every real angle is covered, never past it', () => {
    const REAL_ANGLES = [
      'odometer',
      'left',
      'front',
      'right',
      'rear',
      'top',
      'keys',
      'vin',
    ];
    expect(REAL_ANGLES).toHaveLength(REQUIRED_PHOTO_COUNT);
    // A re-pick doubles up "rear" — coverage still reads 8, not 9.
    expect(
      requiredPhotoCoverage([...REAL_ANGLES, 'rear'].map((angle) => ({ angle })))
    ).toBe(REQUIRED_PHOTO_COUNT);
  });
});

describe('isSupersededEvidence — the retake left an original behind (M-26)', () => {
  it('is false for the only photo at an angle', () => {
    const evidence = [{ id: 'e1', angle: 'rear' }];
    expect(isSupersededEvidence(evidence, evidence[0])).toBe(false);
  });

  it('is true for every earlier photo at an angle, false for the latest', () => {
    const evidence = [
      { id: 'e1', angle: 'rear' },
      { id: 'e2', angle: 'front' },
      { id: 'e3', angle: 'rear' },
    ];
    expect(isSupersededEvidence(evidence, evidence[0])).toBe(true);
    expect(isSupersededEvidence(evidence, evidence[1])).toBe(false);
    expect(isSupersededEvidence(evidence, evidence[2])).toBe(false);
  });

  it('never marks an angle-less photo (a close-up) as superseded', () => {
    const evidence = [
      { id: 'e1', angle: null },
      { id: 'e2', angle: null },
    ];
    expect(isSupersededEvidence(evidence, evidence[0])).toBe(false);
    expect(isSupersededEvidence(evidence, evidence[1])).toBe(false);
  });
});

describe('evidenceTilePresentationFor', () => {
  it('reads "Replaced", quietly, for a superseded original regardless of its own status', () => {
    const evidence = [
      { id: 'e1', angle: 'rear', status: 'done' as const },
      { id: 'e2', angle: 'rear', status: 'queued' as const },
    ];
    expect(evidenceTilePresentationFor(evidence[0], evidence)).toEqual({
      emphasis: 'quiet',
      label: 'Replaced',
    });
  });

  it('keeps the attention mark on a superseded original whose upload FAILED', () => {
    const evidence = [
      { id: 'e1', angle: 'rear', status: 'failed' as const },
      { id: 'e2', angle: 'rear', status: 'queued' as const },
    ];
    expect(evidenceTilePresentationFor(evidence[0], evidence)).toEqual(
      evidenceTilePresentation('failed')
    );
  });

  it('falls through to the ordinary status presentation when not superseded', () => {
    const evidence = [{ id: 'e1', angle: 'rear', status: 'failed' as const }];
    expect(evidenceTilePresentationFor(evidence[0], evidence)).toEqual(
      evidenceTilePresentation('failed')
    );
  });
});

describe('reviewConditionClaim — four states, not three', () => {
  it('is "marked" whenever a mark exists, regardless of the attestation timestamp', () => {
    expect(reviewConditionClaim(1, null, [])).toBe('marked');
    expect(reviewConditionClaim(2, '2026-08-18T00:00:00.000Z', [])).toBe('marked');
    // A chip never outranks a real mark.
    expect(reviewConditionClaim(1, null, ['DirtyVehicle'])).toBe('marked');
  });

  it('separates silence from a genuine clean claim at zero marks', () => {
    expect(reviewConditionClaim(0, null, [])).toBe('unstated');
    expect(reviewConditionClaim(0, '2026-08-18T00:00:00.000Z', [])).toBe('clean');
  });

  it('reads a ticked visibility chip as a STATEMENT, never as silence (S2)', () => {
    // The S2 attestation-visibility ruling (RELEASE_SOURCE_PIN_LOG,
    // 2026-08-16): a driver who truthfully marked "Dirty vehicle" has said
    // something about this car, and `canFinish` has honoured that since. The
    // review step read the same session as `unstated` and printed an amber
    // "Confirm this vehicle's condition." at a driver who already had.
    expect(reviewConditionClaim(0, null, ['DirtyVehicle'])).toBe('limited');
    expect(reviewConditionClaim(0, null, ['Dark', 'Rain'])).toBe('limited');
  });

  it('treats a blank/unrecognised conditions array as silence, not a statement', () => {
    expect(reviewConditionClaim(0, null, [''])).toBe('unstated');
  });
});

describe('reviewConditionClaimLine', () => {
  it('is NEUTRAL for a stated visibility limitation and names the chip the driver tapped', () => {
    const line = reviewConditionClaimLine('limited', ['DirtyVehicle']);
    expect(line?.tone).toBe('neutral');
    expect(line?.text).toContain('Dirty vehicle');
    expect(line?.text).toContain('cannot be reported clean');
    // Never the amber prompt: that sentence belongs to silence alone.
    expect(line?.text).not.toContain("Confirm this vehicle's condition");
  });

  it('lists two chips the way the diagram screen does', () => {
    expect(reviewConditionClaimLine('limited', ['Dark', 'Snow'])?.text).toContain(
      'Dark and Snow'
    );
  });

  it('is the one attention-toned line the review step still owes the driver', () => {
    expect(reviewConditionClaimLine('unstated')).toEqual({
      tone: 'attention',
      text: "Confirm this vehicle's condition.",
    });
  });

  it('states the clean claim in a neutral tone — it is not a warning', () => {
    expect(reviewConditionClaimLine('clean')).toEqual({
      tone: 'neutral',
      text: 'You reported no damage on this vehicle.',
    });
  });

  it('renders nothing once a mark exists — the marks list below already says it', () => {
    expect(reviewConditionClaimLine('marked')).toBeNull();
  });
});

describe('evidenceTilePresentation — quiet default, attention only when exceptional', () => {
  it('treats "queued" (saved on this iPhone) as the QUIET default, not a warning', () => {
    // This is the falsifiable core of the S4 change: the pre-S4 tile printed
    // amber "SAVED LOCALLY" caps on this exact status, on every tile, always.
    expect(evidenceTilePresentation('queued')).toEqual({
      emphasis: 'quiet',
      label: 'Saved locally',
    });
  });

  it('treats a completed sync as quiet too — it is not exceptional either', () => {
    expect(evidenceTilePresentation('done').emphasis).toBe('quiet');
  });

  it('reserves attention for an in-flight or failed upload only', () => {
    expect(evidenceTilePresentation('syncing').emphasis).toBe('attention');
    expect(evidenceTilePresentation('failed').emphasis).toBe('attention');
    expect(evidenceTilePresentation('blocked').emphasis).toBe('attention');
  });

  it('covers every QueueStatus with no fallthrough gap', () => {
    const statuses: Parameters<typeof evidenceTilePresentation>[0][] = [
      'queued',
      'syncing',
      'done',
      'failed',
      'blocked',
    ];
    for (const status of statuses) {
      expect(() => evidenceTilePresentation(status)).not.toThrow();
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// D2 (slop-fix wave, 2026-09-08)
// ───────────────────────────────────────────────────────────────────────────

describe('syncBannerPresentation — the tone map (D2-1)', () => {
  const input = { pending: 8, synced: 0, deviceName: 'iPhone' };

  it('treats queued and offline as NEUTRAL, not a warning', () => {
    // The falsifiable core: this module's own ruling above says queued is the
    // QUIET default, and the banner painted it amber anyway — the ordinary
    // outcome of a durable-first design drawn as an exception, on every
    // screen of the wizard, always.
    expect(syncBannerPresentation('queued', input).tone).toBe('neutral');
    expect(syncBannerPresentation('offline', input).tone).toBe('neutral');
  });

  it('reserves danger for a send that actually failed', () => {
    expect(syncBannerPresentation('failed', input).tone).toBe('danger');
  });

  it('never titles the danger state with a claim the body can contradict', () => {
    // The measured screenshot: a red "Sync needs attention" over the body
    // "Signed and saved. Complete the stop when every vehicle is done." The
    // title is scoped to the SEND now, which is the only thing that failed.
    const failed = syncBannerPresentation('failed', input);
    expect(failed.title).toBe('Evidence not sent yet');
    expect(failed.title).not.toContain('attention');
  });

  it('spends green on the terminal-good state alone', () => {
    expect(syncBannerPresentation('synced', input).tone).toBe('success');
    expect(syncBannerPresentation('syncing', input).tone).toBe('info');
    for (const status of ['queued', 'offline', 'failed'] as const) {
      expect(syncBannerPresentation(status, input).tone).not.toBe('success');
    }
  });

  it('names the device the way the rest of the app does', () => {
    expect(syncBannerPresentation('queued', input).title).toBe(
      '8 saved on this iPhone'
    );
  });

  it('covers every status with no fallthrough gap', () => {
    for (const status of [
      'queued',
      'offline',
      'syncing',
      'synced',
      'failed',
    ] as const) {
      const presentation = syncBannerPresentation(status, input);
      expect(presentation.title.length).toBeGreaterThan(0);
      expect(presentation.detail.length).toBeGreaterThan(0);
    }
  });
});

describe('syncButtonLabel — nothing is retried until something has failed (D2-2)', () => {
  it('offers to SEND on the first attempt', () => {
    expect(syncButtonLabel('queued')).toBe('Send evidence now');
    expect(syncButtonLabel('offline')).toBe('Send evidence now');
  });

  it('offers to RETRY once a send has failed or been blocked', () => {
    expect(syncButtonLabel('failed')).toBe('Retry evidence sync');
    expect(syncButtonLabel('blocked')).toBe('Retry evidence sync');
  });

  it('offers the control only while something is still owed', () => {
    expect(syncActionOffered('queued')).toBe(true);
    expect(syncActionOffered('offline')).toBe(true);
    expect(syncActionOffered('failed')).toBe(true);
    expect(syncActionOffered('syncing')).toBe(false);
    expect(syncActionOffered('synced')).toBe(false);
  });

  it('narrows the banner status to the action family without losing failure', () => {
    expect(syncActionStatus('failed')).toBe('failed');
    expect(syncActionStatus('offline')).toBe('offline');
    expect(syncActionStatus('queued')).toBe('queued');
  });
});

describe('stepReadiness — the primary is not decoration (D2-7)', () => {
  const base = {
    requiredPhotosCovered: false,
    photoCount: 0,
    photoTotal: 8,
    conditionStated: false,
    signerNameEntered: false,
    missingSignatureRoles: ['consignor'] as SignatureRole[],
  };

  it('refuses the photos step until every required angle is covered', () => {
    const blocked = stepReadiness('photos', base);
    expect(blocked.ready).toBe(false);
    expect(blocked.reason).toBe('8 more required photos before you can continue.');
    expect(
      stepReadiness('photos', { ...base, photoCount: 7 }).reason
    ).toBe('1 more required photo before you can continue.');
    expect(
      stepReadiness('photos', {
        ...base,
        requiredPhotosCovered: true,
        photoCount: 8,
      })
    ).toEqual({ ready: true, reason: null });
  });

  it('refuses the review step only while the condition is genuinely unstated', () => {
    expect(stepReadiness('review', base).ready).toBe(false);
    expect(stepReadiness('review', { ...base, conditionStated: true })).toEqual({
      ready: true,
      reason: null,
    });
  });

  it('names all three satisfiers, so the refusal is satisfiable (C-26)', () => {
    const reason = stepReadiness('review', base).reason ?? '';
    expect(reason).toContain('Mark what you found');
    expect(reason).toContain('report no damage');
    expect(reason).toContain('visibility limitation');
  });

  it('lets a stated visibility limitation through the review step (S2)', () => {
    // The S2 ruling is upstream of this predicate: `conditionStated` is
    // `conditionExitSatisfied`, whose third arm is the ticked chip. This test
    // pins that the readiness gate ADDS no fourth requirement on top of it.
    expect(stepReadiness('review', { ...base, conditionStated: true }).ready).toBe(
      true
    );
  });

  it('refuses the sign step for an empty name, an empty pad, or both', () => {
    expect(stepReadiness('sign', base).reason).toBe(
      "Enter the signer's full name and capture their signature."
    );
    expect(
      stepReadiness('sign', { ...base, missingSignatureRoles: [] }).reason
    ).toBe("Enter the signer's full name.");
    expect(
      stepReadiness('sign', { ...base, signerNameEntered: true }).reason
    ).toBe("Capture the consignor's signature.");
    expect(
      stepReadiness('sign', {
        ...base,
        signerNameEntered: true,
        missingSignatureRoles: [],
      })
    ).toEqual({ ready: true, reason: null });
  });

  it('names the missing role instead of the generic "the signer" (C-26)', () => {
    expect(
      stepReadiness('sign', {
        ...base,
        signerNameEntered: true,
        missingSignatureRoles: ['consignee'],
      }).reason
    ).toBe("Capture the consignee's signature.");
    expect(
      stepReadiness('sign', {
        ...base,
        signerNameEntered: true,
        missingSignatureRoles: ['driver'],
      }).reason
    ).toBe("Capture the driver's signature.");
    expect(
      stepReadiness('sign', {
        ...base,
        signerNameEntered: true,
        missingSignatureRoles: ['consignor', 'driver'],
      }).reason
    ).toBe("Capture the consignor's and driver's signatures.");
  });

  it('always pairs "not ready" with a reason, and "ready" with none', () => {
    const cases = [
      ['photos', base],
      ['review', base],
      ['sign', base],
      ['photos', { ...base, requiredPhotosCovered: true }],
      ['review', { ...base, conditionStated: true }],
      [
        'sign',
        { ...base, signerNameEntered: true, missingSignatureRoles: [] },
      ],
    ] as const;
    for (const [step, input] of cases) {
      const answer = stepReadiness(step, input);
      expect(answer.ready ? answer.reason : typeof answer.reason).toBe(
        answer.ready ? null : 'string'
      );
    }
  });
});

describe('signedAtLabel (D2-1)', () => {
  it('states the time the signature was taken', () => {
    expect(signedAtLabel('2026-09-08T14:58:00.000Z')).toMatch(/^Signed \d/);
  });

  it('falls back to the bare word rather than printing "Invalid Date"', () => {
    expect(signedAtLabel(null)).toBe('Signed');
    expect(signedAtLabel(undefined)).toBe('Signed');
    expect(signedAtLabel('not-a-date')).toBe('Signed');
  });

  it('lists three missing roles as a plain series', () => {
    expect(missingSignatureMessage(['consignor', 'driver', 'consignee'])).toBe(
      "Capture the consignor's, driver's and consignee's signatures."
    );
  });
});
