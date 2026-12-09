import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { canFinish, canProceedToSign } from '@billingclerk/core/capture-flow';
import { PHOTO_ANGLES } from '@billingclerk/shared/inspection-shared';
import {
  captureHydration,
  captureStateForSession,
  photoCoverageByVehicle,
  suggestedAngleForSession,
} from './session-capture';
import type { DurableInspectionSession, QueuedEvidence } from './store-types';

/**
 * The hydration site, which is the ONE place the durable attestation becomes a
 * reducer fact. It is a pure `.ts` module precisely so this can be asserted —
 * the screen that dispatches it cannot be rendered by any suite in this repo.
 */
vi.mock('expo-sqlite/kv-store', () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) },
}));
vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'document:///' } },
  Directory: class {},
  File: class {},
}));
// The store's QA hook reaches `@/lib/runtime-modes`, which reaches React
// Native's untranspiled Flow. Without this the suite reports "Expected 'from',
// got 'typeOf'" and collects ZERO tests — a green-looking file that asserts
// nothing (C-35).
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));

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

describe('captureHydration — the attestation reaches the reducer', () => {
  it('carries `attested` off the durable field', () => {
    expect(captureHydration(session()).attested).toBe(false);
    expect(
      captureHydration(session({ conditionNoDamageAt: '2026-08-16T09:00:00.000Z' }))
        .attested
    ).toBe(true);
  });

  it('is what makes Finish reachable on a clean vehicle', () => {
    // End to end through the real engine: eight angles, no marks. Dropping the
    // hydration line leaves `attested` false forever and the driver can never
    // finish a genuinely clean car — the failure mode that would be reported as
    // "the app is broken", not as a missing field.
    const silent = captureStateForSession(session());
    expect(canProceedToSign(silent)).toBe(true);
    expect(canFinish(silent)).toBe(false);

    const attested = captureStateForSession(
      session({ conditionNoDamageAt: '2026-08-16T09:00:00.000Z' })
    );
    expect(canFinish(attested)).toBe(true);
  });

  it('carries `conditionsRecorded` off the durable chips', () => {
    expect(captureHydration(session()).conditionsRecorded).toBe(false);
    expect(
      captureHydration(session({ conditions: ['Dark'] })).conditionsRecorded
    ).toBe(true);
  });

  it('is what makes Finish reachable on a vehicle nobody could fully SEE', () => {
    // End to end through the real engine, and this test exists because its
    // absence was measured: hardcoding the hydration line to `false` left all
    // 816 mobile tests green while the Finish button silently refused every
    // chips-only vehicle. That is defect class C-39 in miniature — a field
    // wired all the way through with no reader asserting it — which is the
    // very class this slice was opened to close.
    const chipped = captureStateForSession(session({ conditions: ['Dark'] }));
    expect(canProceedToSign(chipped)).toBe(true);
    expect(canFinish(chipped)).toBe(true);
    // And it is NOT the clean claim: the attestation stays unmade.
    expect(chipped.attested).toBe(false);
    // The silent vehicle is untouched by the widening.
    expect(canFinish(captureStateForSession(session()))).toBe(false);
  });

  it('does not treat a removed mark as a stated condition', () => {
    const withTombstone = captureStateForSession(
      session({
        damages: [
          {
            id: 'm1',
            code: 'S',
            area: null,
            note: null,
            view: null,
            x: null,
            y: null,
            anchorEvidenceId: null,
            removedAt: '2026-08-16T10:00:00.000Z',
            status: 'queued',
            attempts: 0,
            remoteId: null,
            error: null,
          },
        ],
      })
    );
    expect(withTombstone.damageCount).toBe(0);
    expect(canFinish(withTombstone)).toBe(false);
  });
});

describe('suggestedAngleForSession starts at the TOP of the sequence', () => {
  it('opens on the first angle still owed', () => {
    const partial = session({ evidence: [photo('odometer', 'p0')] });
    expect(suggestedAngleForSession(partial)).toBe('left');
  });

  it('falls back to PHOTO_ANGLES[0], not to a hardcoded slot', () => {
    // The fallback used to be `'front'` — the THIRD entry. A driver re-entering
    // a fully covered car landed mid-rail with no indication why, against the
    // owner's stated flow ("start at the top, auto-advance"). Asserted against
    // the shared list rather than the literal, so reordering the checklist
    // moves this with it instead of silently pointing somewhere else.
    expect(suggestedAngleForSession(session())).toBe(PHOTO_ANGLES[0]);
    expect(suggestedAngleForSession(session())).toBe('odometer');
    expect(suggestedAngleForSession(session())).not.toBe('front');
  });
});

describe('photoCoverageByVehicle — what the Stop Workspace row shows and routes on', () => {
  const covered = (angles: readonly string[]) =>
    angles.map((angle, index) => photo(angle, `${angle}-${index}`));

  it('counts the REQUIRED angles a session holds, per vehicle', () => {
    const counts = photoCoverageByVehicle(
      [
        session({ vehicleId: 'v1', evidence: covered(['odometer', 'left', 'front']) }),
        session({ key: 'load-1:v2:Pickup', vehicleId: 'v2', evidence: [] }),
      ],
      'load-1',
      ['v1', 'v2']
    );
    expect(counts.get('v1')).toBe(3);
    expect(counts.get('v2')).toBe(0);
  });

  it('counts a retaken angle once, never twice', () => {
    // Two photos in the same slot is a retake, not coverage of two slots. A
    // count that double-counted would call a car complete at five real angles
    // and route the driver to review with three slots empty.
    const counts = photoCoverageByVehicle(
      [session({ vehicleId: 'v1', evidence: covered(['left', 'left', 'front']) })],
      'load-1',
      ['v1']
    );
    expect(counts.get('v1')).toBe(2);
  });

  it('gives a close-up no coverage credit at all', () => {
    // A close-up carries `angle: null` — it documents a mark and satisfies no
    // checklist slot. Counting raw evidence length instead of covered angles
    // would let three close-ups of one dent mark a car as further along than it
    // is, and send the driver to sign for photos nobody took.
    const closeUp = { ...photo('front', 'c1'), angle: null, conditionMarkId: 'm1' };
    const counts = photoCoverageByVehicle(
      [session({ vehicleId: 'v1', evidence: [...covered(['front']), closeUp] })],
      'load-1',
      ['v1']
    );
    expect(counts.get('v1')).toBe(1);
  });

  it('reaches the full required set, which is what unlocks review', () => {
    const counts = photoCoverageByVehicle(
      [session({ vehicleId: 'v1', evidence: covered([...PHOTO_ANGLES]) })],
      'load-1',
      ['v1']
    );
    expect(counts.get('v1')).toBe(PHOTO_ANGLES.length);
  });

  it('drops a session whose vehicle has left the manifest', () => {
    // Same scoping law as the mark counts: a session left behind by a vehicle
    // dispatch swapped out must not contribute — or, worse, silently satisfy a
    // count and route a driver to review for a car that is not on this stop.
    const counts = photoCoverageByVehicle(
      [session({ vehicleId: 'gone', evidence: covered([...PHOTO_ANGLES]) })],
      'load-1',
      ['v1']
    );
    expect(counts.size).toBe(0);
  });

  it('reports the legacy null-vehicle session under the LOAD id', () => {
    const counts = photoCoverageByVehicle(
      [session({ vehicleId: null, evidence: covered(['odometer', 'left']) })],
      'load-1',
      []
    );
    expect(counts.get('load-1')).toBe(2);
  });

  it('will not let a legacy session masquerade as a manifest vehicle', () => {
    const counts = photoCoverageByVehicle(
      [session({ vehicleId: null, evidence: covered([...PHOTO_ANGLES]) })],
      'load-1',
      ['v1']
    );
    expect(counts.size).toBe(0);
  });
});

describe('the inspection screen gates Finish on canFinish, not canProceedToSign', () => {
  const SCREEN = readFileSync(
    path.join(
      path.dirname(new URL(import.meta.url).pathname),
      '..',
      'screens',
      'inspection-screen.tsx'
    ),
    'utf8'
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  it('has no remaining canProceedToSign call site', () => {
    // Layer 1: `sign-inspection` is never MINTED unsatisfied. A missed call
    // site here type-checks, lints clean and passes every unit test, and the
    // only symptom is a driver signing a car nobody said anything about.
    expect(SCREEN).not.toContain('canProceedToSign');
    expect(SCREEN).toContain('canSign: canFinish(capture)');
    // D2-7 re-pinned this to the PROPERTY rather than a prop name. The footer
    // no longer takes `canFinish` directly — it takes a readiness answer — so
    // what has to hold is that the sign step's primary is still refused on
    // `canFinish`, and that BOTH footers (the accessibility layout renders its
    // own) read the same derived value rather than one of them drifting to a
    // weaker gate.
    expect(SCREEN).toMatch(
      /finishBlocked\s*=\s*step === 'sign' && !canFinish\(capture\)/
    );
    expect(SCREEN).toMatch(/primaryReady\s*=\s*readiness\.ready && !finishBlocked/);
    expect(SCREEN.match(/ready=\{primaryReady\}/g)).toHaveLength(2);
  });

  it('hydrates the reducer from the stored session on focus', () => {
    expect(SCREEN).toContain('dispatch(captureHydration(stored))');
  });
});
