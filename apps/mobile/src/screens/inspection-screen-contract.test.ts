import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  initialStepForSession,
  inspectionFooterStatus,
  inspectionSyncStatus,
} from './inspection-screen-contract';
import type { DurableInspectionSession, QueuedEvidence } from '@/inspection/store-types';

const ANGLES = [
  'front',
  'left',
  'right',
  'rear',
  'top',
  'odometer',
  'keys',
  'vin',
] as const;

function photo(angle: string, id: string): QueuedEvidence {
  return {
    id,
    angle,
    localUri: `document:///${id}.jpg`,
    status: 'done',
    attempts: 1,
    remoteId: `r-${id}`,
    error: null,
    digest: null,
    bytes: 1,
    conditionMarkId: null,
  };
}

function session(
  overrides: Partial<DurableInspectionSession> = {}
): DurableInspectionSession {
  return {
    key: 'load-1:vehicle-1:Pickup',
    loadId: 'load-1',
    vehicleId: 'vehicle-1',
    phase: 'Pickup',
    token: null,
    inspectionId: null,
    signerName: null,
    odometer: null,
    conditions: [],
    comments: null,
    signatures: {},
    signatureLocation: null,
    evidence: ANGLES.map((angle, index) => photo(angle, `p${index}`)),
    damages: [],
    damageCount: 0,
    finishQueuedAt: null,
    signedAt: null,
    workflowConfirmedAt: null,
    completedAt: null,
    stopAssertedAt: null,
    conditionNoDamageAt: null,
    feedback: { answer: null, notes: null, dismissedAt: null, submittedAt: null },
    updatedAt: '2026-08-16T00:00:00.000Z',
    ...overrides,
    tripScope: overrides.tripScope ?? null,
  };
}

describe('initialStepForSession — F8, the restored wizard step after a kill', () => {
  it('capture incomplete: lands on photos even with every OTHER field filled in', () => {
    const incomplete = session({
      evidence: ANGLES.slice(0, 5).map((angle, index) => photo(angle, `p${index}`)),
      signerName: 'Jane Consignor',
      signatures: { consignor: 'document:///sig.png' },
    });

    expect(initialStepForSession(incomplete)).toBe('photos');
  });

  it('capture complete, nothing signed and no name typed: lands on review — the next unstarted step', () => {
    expect(initialStepForSession(session())).toBe('review');
  });

  it('an EMPTY typed name does not count as "started signing"', () => {
    // The field's onChangeText persists on every keystroke, including the
    // empty string produced by clearing it — that must not be read back as
    // "the driver started signing".
    expect(initialStepForSession(session({ signerName: '' }))).toBe('review');
  });

  it('a durably typed signer name alone routes back to sign', () => {
    expect(
      initialStepForSession(session({ signerName: 'Jane Consignor' }))
    ).toBe('sign');
  });

  it('a durably staged signature alone (no typed name yet) routes back to sign', () => {
    expect(
      initialStepForSession(
        session({ signatures: { consignor: 'document:///sig.png' } })
      )
    ).toBe('sign');
  });

  it('every required signature staged plus the name: still sign, not review', () => {
    expect(
      initialStepForSession(
        session({
          signerName: 'Jane Consignor',
          signatures: { consignor: 'document:///c.png', driver: 'document:///d.png' },
        })
      )
    ).toBe('sign');
  });

  it('finishQueuedAt set: lands on review — Finish already staged every signature, nothing left to sign', () => {
    expect(
      initialStepForSession(
        session({
          finishQueuedAt: '2026-08-16T09:00:00.000Z',
          signerName: 'Jane Consignor',
          signatures: { consignor: 'document:///c.png', driver: 'document:///d.png' },
        })
      )
    ).toBe('review');
  });

  it('finishQueuedAt wins over an (unexpected) incomplete capture — never sent backward into re-shooting photos', () => {
    const defensive = session({
      finishQueuedAt: '2026-08-16T09:00:00.000Z',
      evidence: ANGLES.slice(0, 2).map((angle, index) => photo(angle, `p${index}`)),
    });

    expect(initialStepForSession(defensive)).toBe('review');
  });
});

describe('inspectionSyncStatus — one precedence, shared by the banner and the fold line (M-30)', () => {
  it('is "syncing" while working, regardless of the other counts', () => {
    expect(
      inspectionSyncStatus({ failedCount: 1, pendingCount: 1, working: true })
    ).toBe('syncing');
  });

  it('is "failed" whenever anything failed, even with nothing pending', () => {
    expect(
      inspectionSyncStatus({ failedCount: 1, pendingCount: 0, working: false })
    ).toBe('failed');
  });

  it('is "queued" with something pending and nothing failed', () => {
    expect(
      inspectionSyncStatus({ failedCount: 0, pendingCount: 2, working: false })
    ).toBe('queued');
  });

  it('is "synced" once nothing is working, failed, or pending', () => {
    expect(
      inspectionSyncStatus({ failedCount: 0, pendingCount: 0, working: false })
    ).toBe('synced');
  });

  it('working outranks failed outranks queued', () => {
    expect(
      inspectionSyncStatus({ failedCount: 1, pendingCount: 1, working: false })
    ).toBe('failed');
  });
});

describe('the screen actually calls initialStepForSession on rehydrate', () => {
  // Source guard, and honest about it: `apps/mobile` runs vitest in a `node`
  // environment with no React renderer, so the real proof — kill the app on
  // the sign step, relaunch, land on sign — can only be exercised on device.
  // This pins the wiring the on-device journey depends on: the function
  // above is provably correct in isolation (the branch tests) and provably
  // CALLED from the one rehydrate effect that restores everything else
  // (this guard). Comments stripped first, matching this repo's other
  // source guards, so this test cannot pass by matching its own prose.
  const SCREEN = readFileSync(
    path.join(
      path.dirname(new URL(import.meta.url).pathname),
      'inspection-screen.tsx'
    ),
    'utf8'
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  // Scoped to the rehydrate effect's OWN callback body, not the file at
  // large — the two tests below claim the call happens "inside the
  // focus-rehydrate effect", and a bare `SCREEN.toContain` would pass just
  // as happily if these lines moved to some unrelated handler elsewhere in
  // the screen. `useFocusEffect(useCallback(() => {` opens the effect this
  // screen has exactly one of; `\n  }, [` is the useCallback's own
  // dependency-array opener that closes the callback body right after it —
  // both anchors are asserted unique below so a future refactor that moves
  // either one fails LOUD here instead of silently widening what this test
  // actually pins.
  const EFFECT_START = "useFocusEffect(\n    useCallback(() => {";
  const EFFECT_END = '\n    }, [';
  const startIndex = SCREEN.indexOf(EFFECT_START);
  const endIndex = SCREEN.indexOf(EFFECT_END, startIndex + 1);
  if (
    startIndex === -1 ||
    endIndex === -1 ||
    SCREEN.indexOf(EFFECT_START, startIndex + 1) !== -1
  ) {
    throw new Error(
      'inspection-screen-contract.test.ts: the focus-rehydrate effect anchors ' +
        '(EFFECT_START/EFFECT_END) no longer uniquely bound the effect in ' +
        'inspection-screen.tsx — update this guard alongside the refactor.'
    );
  }
  const REHYDRATE_EFFECT = SCREEN.slice(startIndex, endIndex);

  it('calls initialStepForSession(stored) inside the focus-rehydrate effect', () => {
    expect(REHYDRATE_EFFECT).toContain('initialStepForSession(stored)');
  });

  it('applies the restored step to BOTH the screen state and the reducer', () => {
    // Screen state (`step`) is what `InspectionStepContent` and the tab bar
    // actually read; the reducer's `goToStep` is what `goTo` uses too, kept
    // here so the two do not drift apart the moment either is read again.
    expect(REHYDRATE_EFFECT).toContain('setStep(restoredStep)');
    expect(REHYDRATE_EFFECT).toContain("dispatch({ type: 'goToStep', step: restoredStep })");
  });

  it('no longer seeds step from a bare literal alone with no rehydrate override', () => {
    // Regression-shaped: the ORIGINAL defect was seeding `step` at 'photos'
    // and never touching it again after this point. The initial useState
    // seed staying 'photos' is fine — it is what a BRAND NEW session
    // legitimately starts at — as long as the rehydrate effect can still
    // override it, which the two assertions above already prove.
    expect(SCREEN).toContain("useState<CaptureStep>('photos')");
  });
});

describe('inspectionFooterStatus — the ONE sync line (D2-10)', () => {
  it('states the durable-first default without alarm', () => {
    expect(inspectionFooterStatus('queued', { pending: 8 })).toEqual({
      label: '8 saved on device',
      tone: 'neutral',
    });
  });

  it('does not sound a second alarm for a failure the banner already owns', () => {
    // `SyncStatusBanner` is the one error channel (S4). A danger-toned footer
    // beside a danger-toned banner is the same fact shouted twice — the exact
    // composition defect D2-1 names.
    expect(inspectionFooterStatus('failed', { pending: 3 }).tone).toBe('neutral');
    expect(inspectionFooterStatus('failed', { pending: 3 }).label).toBe(
      'Not sent yet'
    );
  });

  it('spends green on the terminal-good state alone', () => {
    expect(inspectionFooterStatus('synced', { pending: 0 }).tone).toBe('success');
    expect(inspectionFooterStatus('syncing', { pending: 2 }).tone).toBe('info');
  });

  it('fits a one-line StatusIndicator — every label is a short word or count', () => {
    for (const status of ['queued', 'syncing', 'synced', 'failed'] as const) {
      expect(
        inspectionFooterStatus(status, { pending: 8 }).label.length
      ).toBeLessThanOrEqual(20);
    }
  });
});
