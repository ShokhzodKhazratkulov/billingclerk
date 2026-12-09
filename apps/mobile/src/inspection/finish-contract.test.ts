/**
 * The Finish path — the first test it has ever had.
 *
 * While `finish()` lived inside `inspection-screen.tsx` it was unreachable:
 * apps/mobile has no React renderer in its test setup. Every assertion here is
 * on behaviour that was previously covered by nothing, on the one path that
 * makes an inspection legally final.
 *
 * The repository is REAL. Only the native edges are faked — the key-value
 * store, the filesystem and the location provider — so the ordering claims are
 * measured against the store the app actually writes, not a stub that agrees
 * with the code.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enqueuePhoto,
  listSessionCommands,
  loadSession,
  loadSessionByKey,
  saveSession,
  type DurableInspectionSession,
} from './repository';
import {
  finishInspection,
  finishMessage,
  requiredSignatureRoles,
  type FinishInspectionEffects,
} from './finish-contract';
import type { SignatureRole } from './store';
import { bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  fileSeq: 0,
}));
const runtimeModes = vi.hoisted(() => ({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
}));
const locationState = vi.hoisted(() => ({
  granted: false,
  position: null as { coords: { latitude: number; longitude: number } } | null,
  /** Non-null makes BOTH expo-location calls reject, as iOS really can. */
  throws: null as string | null,
  /** What the caller asked for — the maxAge bound is a real argument. */
  lastOptions: null as { maxAge?: number } | null,
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => nativeState.values[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));
vi.mock('@/lib/runtime-modes', () => ({ mobileRuntimeModes: runtimeModes }));
vi.mock('expo-location', () => ({
  getForegroundPermissionsAsync: vi.fn(async () => {
    if (locationState.throws) throw new Error(locationState.throws);
    return { granted: locationState.granted };
  }),
  getLastKnownPositionAsync: vi.fn(async (options?: { maxAge?: number }) => {
    locationState.lastOptions = options ?? null;
    if (locationState.throws) throw new Error(locationState.throws);
    return locationState.position;
  }),
}));

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }
    create() {}
    delete() {}
  }
  class File {
    uri: string;
    exists = true;
    size = 2048;
    md5: string;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
      nativeState.fileSeq += 1;
      this.md5 = `digest-${nativeState.fileSeq}`;
    }
    async copy() {}
    delete() {
      this.exists = false;
    }
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});

interface Harness {
  effects: FinishInspectionEffects;
  /** Every role the pads were actually asked for, in order. */
  asked: SignatureRole[];
  persisted: number;
  /** The session `sync` received — non-null only if sync ran at all. */
  syncedWith: DurableInspectionSession | null;
  refreshed: number;
  /** Times the finish asked the stop to close out. */
  closedOut: number;
  current: () => DurableInspectionSession;
}

function harness(
  session: DurableInspectionSession,
  options: {
    signature?: (role: SignatureRole) => string | null;
    completes?: boolean;
    /** A store or disk error escaping the drain loop, after the stamp. */
    syncThrows?: string;
    onCommandsThrows?: string;
  } = {}
): Harness {
  let current = session;
  const state: Harness = {
    asked: [],
    persisted: 0,
    syncedWith: null,
    refreshed: 0,
    closedOut: 0,
    current: () => current,
    effects: {
      persist: async (patch) => {
        state.persisted += 1;
        current = await saveSession({ ...current, ...patch });
        return current;
      },
      captureSignature: async (role) => {
        state.asked.push(role);
        return (options.signature ?? (() => `file:///${role}.png`))(role);
      },
      // `completedAt` is NOT a driver-editable field — `saveSession` drops it
      // on purpose, because it belongs to the outbox. The real
      // `syncInspectionSession` returns the session its own mutation produced,
      // so the fake returns the value the same way rather than trying to
      // persist it.
      sync: async (next) => {
        state.syncedWith = next;
        if (options.syncThrows) throw new Error(options.syncThrows);
        current = options.completes
          ? { ...next, completedAt: new Date().toISOString() }
          : next;
        return current;
      },
      onSession: (next) => {
        current = next;
      },
      onCommands: async () => {
        if (options.onCommandsThrows) throw new Error(options.onCommandsThrows);
      },
      refreshLoads: async () => {
        state.refreshed += 1;
      },
      closeOutIfComplete: async () => {
        state.closedOut += 1;
      },
    },
  };
  return state;
}

/** A session with one photo — enough evidence to clear the photo gate. */
async function sessionWithPhoto(key: string, phase: 'Pickup' | 'Delivery') {
  const session = await loadSession(key, phase, 'vehicle-1');
  return enqueuePhoto(session, 'file:///front.jpg', 'front');
}

const READY = { signerName: 'Ana Ruiz', canSign: true, signWarning: null };

beforeEach(() => {
  nativeState.values = {};
  nativeState.fileSeq = 0;
  locationState.granted = false;
  locationState.position = null;
  locationState.throws = null;
  locationState.lastOptions = null;
});

describe('finishInspection', () => {
  it('refuses before it writes anything when an angle is still missing', async () => {
    const session = await sessionWithPhoto('load-1', 'Pickup');
    const test = harness(session);

    const outcome = await finishInspection(
      { current: false },
      {
        phase: 'Pickup',
        signerName: 'Ana Ruiz',
        canSign: false,
        signWarning: 'Capture the rear before signing.',
      },
      test.effects
    );

    expect(outcome).toEqual({
      status: 'refused',
      message: 'Capture the rear before signing.',
    });
    // The refusal has to land BEFORE the write, or a half-finished inspection
    // is on disk with a name the driver never confirmed.
    expect(test.persisted).toBe(0);
    expect(test.asked).toEqual([]);
    expect((await loadSessionByKey(session.key))?.finishQueuedAt).toBeNull();
  });

  it('falls back to a usable sentence when nothing explained the refusal', async () => {
    const session = await sessionWithPhoto('load-2', 'Pickup');
    const outcome = await finishInspection(
      { current: false },
      { phase: 'Pickup', signerName: 'Ana', canSign: false, signWarning: null },
      harness(session).effects
    );

    expect(outcome).toEqual({
      status: 'refused',
      message: 'Capture every required angle before signing.',
    });
  });

  it('refuses a blank signer name, whitespace included', async () => {
    const session = await sessionWithPhoto('load-3', 'Pickup');
    const test = harness(session);

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup', signerName: '   ' },
      test.effects
    );

    expect(outcome.status).toBe('refused');
    expect(outcome).toMatchObject({ message: 'Enter the signer’s full name.' });
    expect(test.asked).toEqual([]);
  });

  it('asks Pickup for the consignor and the driver, in that order', async () => {
    const session = await sessionWithPhoto('load-4', 'Pickup');
    const test = harness(session, { completes: true });

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    expect(test.asked).toEqual(['consignor', 'driver']);
    expect(outcome.status).toBe('completed');
  });

  it('names the role that refused to sign, and stops there', async () => {
    const session = await sessionWithPhoto('load-5', 'Pickup');
    const test = harness(session, {
      signature: (role) => (role === 'driver' ? null : `file:///${role}.png`),
    });

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    expect(outcome).toEqual({
      status: 'refused',
      message: 'Driver signature is required.',
    });
    expect(test.syncedWith).toBeNull();
    expect((await loadSessionByKey(session.key))?.finishQueuedAt).toBeNull();
    // The consignor's signature SURVIVES the driver's refusal, read back out of
    // the store rather than off the in-memory mirror. Rolling it back would
    // send the driver looking for a consignor who has already left the dock.
    // It is the DURABLE copy, not the pad's temporary uri — `stageSignature`
    // copies into the evidence directory, and only that copy outlives the app.
    expect(
      (await loadSessionByKey(session.key))?.signatures.consignor
    ).toContain('/inspection-evidence/');
  });

  it('asks Delivery for the consignee alone', async () => {
    const session = await sessionWithPhoto('load-6', 'Delivery');
    const test = harness(session, { completes: true });

    await finishInspection(
      { current: false },
      { ...READY, phase: 'Delivery' },
      test.effects
    );

    expect(test.asked).toEqual(['consignee']);
  });

  it('does not ask a second time for a signature already on disk', async () => {
    const withPhoto = await sessionWithPhoto('load-7', 'Pickup');
    const staged = await saveSession({
      ...withPhoto,
      signatures: { ...withPhoto.signatures, consignor: 'file:///kept.png' },
    });
    const test = harness(staged, { completes: true });

    await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    // A retry after a failed sync must not put the pad back in front of a
    // consignor who has already left the dock.
    expect(test.asked).toEqual(['driver']);
  });

  it('refuses an inspection carrying no photographs', async () => {
    const empty = await loadSession('load-8', 'Pickup', 'vehicle-1');
    const test = harness(empty);

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    expect(outcome).toEqual({
      status: 'refused',
      message: 'Take at least one photo before signing.',
    });
    expect(test.syncedWith).toBeNull();
  });

  it('queues the finish BEFORE it syncs, and reports the completed stop', async () => {
    const session = await sessionWithPhoto('load-9', 'Pickup');
    const test = harness(session, { completes: true });
    locationState.granted = true;
    locationState.position = { coords: { latitude: 41.9, longitude: -87.6 } };

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    // The ordering claim, measured on the session sync actually received: a
    // sync that runs first sends an inspection that is not finished.
    expect(test.syncedWith?.finishQueuedAt).toBeTruthy();
    expect(test.syncedWith?.signatureLocation).toMatchObject({
      lat: 41.9,
      lng: -87.6,
    });
    expect(outcome).toMatchObject({
      status: 'completed',
      message: 'Pickup inspection completed.',
    });
    expect(test.refreshed).toBe(1);
  });

  it('tells the driver the truth when the server never answered', async () => {
    const session = await sessionWithPhoto('load-10', 'Delivery');
    const test = harness(session, { completes: false });

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Delivery' },
      test.effects
    );

    expect(outcome).toMatchObject({
      status: 'queued',
      message: 'Signed and saved. Complete the stop when every vehicle is done.',
    });
    // Never blames connectivity for a gate that has nothing to do with signal —
    // the old copy said "after reconnection" even when the phone was fully
    // online and simply waiting on the closeout gate. C-31.
    if (outcome.status !== 'busy') {
      expect(outcome.message).not.toContain('reconnection');
    }
    // Nothing completed, so the load list has no new truth to read.
    expect(test.refreshed).toBe(0);
    expect(test.current().finishQueuedAt).toBeTruthy();
  });

  it('finishes anyway when the location provider itself fails', async () => {
    const session = await sessionWithPhoto('load-13', 'Pickup');
    const test = harness(session, { completes: true });
    // Location services switched off system-wide mid-finish: the call REJECTS
    // rather than answering "not granted".
    locationState.throws = 'Location services are disabled.';

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    // A coordinate is worth less than a completed stop. Losing the fix must
    // cost the coordinate and nothing else — the alternative strands a driver
    // with both signatures staged and nothing queued.
    expect(outcome.status).toBe('completed');
    expect(test.syncedWith?.signatureLocation).toBeNull();
    expect((await loadSessionByKey(session.key))?.finishQueuedAt).toBeTruthy();
  });

  it('reports a stamped finish as queued when the drain loop then fails', async () => {
    const session = await sessionWithPhoto('load-14', 'Pickup');
    const test = harness(session, {
      syncThrows: 'Saved inspection session is missing.',
    });

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    // The stamp is durable and the outbox will send it. Calling this a refusal
    // tells a driver their signed stop failed while it is on its way.
    expect(outcome).toMatchObject({
      status: 'queued',
      message: 'Signed and saved. Complete the stop when every vehicle is done.',
    });
    expect((await loadSessionByKey(session.key))?.finishQueuedAt).toBeTruthy();
  });

  it('reports queued even when the failure lands before the sync starts', async () => {
    const session = await sessionWithPhoto('load-15', 'Delivery');
    const test = harness(session, {
      onCommandsThrows: 'Command list could not be read.',
    });

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Delivery' },
      test.effects
    );

    expect(outcome.status).toBe('queued');
    // Never reached sync, and the stamp still stands.
    expect(test.syncedWith).toBeNull();
    expect((await loadSessionByKey(session.key))?.finishQueuedAt).toBeTruthy();
  });

  it('still refuses when the failure lands BEFORE the stamp', async () => {
    const session = await sessionWithPhoto('load-16', 'Pickup');
    const test = harness(session, {
      signature: () => null,
      syncThrows: 'unreachable',
    });

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    // The queued-not-refused rule is scoped to failures after the stamp. A
    // signature that was never collected is still a refusal.
    expect(outcome).toEqual({
      status: 'refused',
      message: 'Consignor signature is required.',
    });
    expect((await loadSessionByKey(session.key))?.finishQueuedAt).toBeNull();
  });

  it('holds the guard so a second tap cannot queue the same finish twice', async () => {
    const session = await sessionWithPhoto('load-11', 'Pickup');
    const test = harness(session, { completes: true });
    const guard: { current: boolean } = { current: false };

    const first = finishInspection(
      guard,
      { ...READY, phase: 'Pickup' },
      test.effects
    );
    // Same tick, before the first await resolves — the shape a double tap has.
    const second = await finishInspection(
      guard,
      { ...READY, phase: 'Pickup' },
      test.effects
    );

    expect(second).toEqual({ status: 'busy' });
    expect((await first).status).toBe('completed');
    expect(test.asked).toEqual(['consignor', 'driver']);
    // Released, so a genuine retry after a refusal still works.
    expect(guard.current).toBe(false);
  });

  it('releases the guard when the finish refuses', async () => {
    const session = await sessionWithPhoto('load-12', 'Pickup');
    const guard = { current: false };

    await finishInspection(
      guard,
      { ...READY, phase: 'Pickup', canSign: false },
      harness(session).effects
    );

    expect(guard.current).toBe(false);
  });
});


describe('requiredSignatureRoles', () => {
  it('owes both parties at Pickup and only the consignee at Delivery', () => {
    expect(requiredSignatureRoles('Pickup', {})).toEqual([
      'consignor',
      'driver',
    ]);
    expect(requiredSignatureRoles('Delivery', {})).toEqual(['consignee']);
  });

  it('skips a role already staged, and never asks the other phase for one', () => {
    expect(
      requiredSignatureRoles('Pickup', { consignor: 'file:///a.png' })
    ).toEqual(['driver']);
    expect(
      requiredSignatureRoles('Delivery', { consignor: 'file:///a.png' })
    ).toEqual(['consignee']);
  });
});

describe('finishMessage', () => {
  it('says completed only when the server said so', () => {
    expect(finishMessage('Pickup', true)).toBe('Pickup inspection completed.');
    expect(finishMessage('Pickup', false)).toBe(
      'Signed and saved. Complete the stop when every vehicle is done.'
    );
  });

  it('never blames reconnection for the closeout gate (C-31)', () => {
    // The gate that withholds `confirm-workflow` is `assertStopCloseout`, not
    // signal. Saying "after reconnection" is false the moment the phone has a
    // bar — this asserts the literal string never comes back.
    expect(finishMessage('Pickup', false)).not.toMatch(/reconnection/i);
    expect(finishMessage('Delivery', false)).not.toMatch(/reconnection/i);
  });
});

describe('the legal name the sign command is minted with', () => {
  /**
   * D-2026-0909-9. The delivery of 2026-09-09 was signed under the single
   * letter "T": the driver typed "Test Consignee" while eight photos uploaded
   * through the same store, the durable session kept the first keystroke, and
   * the send read the name back off that session. The persist queue is fixed in
   * `session-persist.ts`; this is the belt behind it. The name that passed
   * READINESS — the one the driver saw — travels on the command, and
   * `queueInspectionFinish` is what stamps it (see `repository.test.ts` for the
   * mint's own guard against a regressed store).
   */
  it('carries the typed name, trimmed, onto the sign command', async () => {
    const session = await sessionWithPhoto('load-name-1', 'Delivery');

    const outcome = await finishInspection(
      { current: false },
      { ...READY, phase: 'Delivery', signerName: '  Test Consignee  ' },
      harness(session).effects
    );

    expect(outcome.status).not.toBe('refused');
    const commands = await listSessionCommands(session.key);
    const sign = commands.find((command) => command.kind === 'sign-inspection');
    expect(sign?.signerName).toBe('Test Consignee');
  });
});
