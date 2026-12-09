import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimCommand,
  completeCommand,
  deferCommand,
  enqueuePhoto,
  listSessionCommands,
  loadSession,
  nextInspectionRetryAt,
  pendingTripInspectionMovementKeys,
  recoverInterruptedCommands,
  resumeAuthenticationCommands,
  saveSession,
  stageSignature,
  queueInspectionFinish,
  queueStopFeedback,
  type DurableInspectionSession,
} from './repository';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  copies: [] as { source: string; destination: string }[],
  deleted: [] as string[],
  failNextWrite: false,
  pauseLegacyRead: false,
  onLegacyRead: null as (() => void) | null,
  releaseLegacyRead: null as (() => void) | null,
}));
const runtimeModes = vi.hoisted(() => ({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => {
      if (
        key === 'billingclerk.inspection.sessions.v1' &&
        nativeState.pauseLegacyRead
      ) {
        nativeState.pauseLegacyRead = false;
        nativeState.onLegacyRead?.();
        await new Promise<void>((resolve) => {
          nativeState.releaseLegacyRead = resolve;
        });
      }
      return nativeState.values[key] ?? null;
    }),
    setItem: vi.fn(async (key: string, value: string) => {
      if (nativeState.failNextWrite) {
        nativeState.failNextWrite = false;
        throw new Error('database or disk is full');
      }
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: runtimeModes,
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

    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }

    async copy(destination: File) {
      nativeState.copies.push({ source: this.uri, destination: destination.uri });
    }

    delete() {
      nativeState.deleted.push(this.uri);
      this.exists = false;
    }
  }

  return {
    Directory,
    File,
    Paths: { document: { uri: 'document:///' } },
  };
});

describe('inspection repository', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.copies.length = 0;
    nativeState.deleted.length = 0;
    nativeState.failNextWrite = false;
    nativeState.pauseLegacyRead = false;
    nativeState.onLegacyRead = null;
    nativeState.releaseLegacyRead = null;
  });

  it('copies selected evidence into durable, vehicle-scoped storage', async () => {
    const session = await loadSession('load-1', 'Pickup', 'vehicle-7');
    const saved = await enqueuePhoto(session, 'file:///selected.jpg', 'front');

    expect(nativeState.copies).toEqual([
      {
        source: 'file:///selected.jpg',
        destination: expect.stringMatching(
          /^document:\/\/\/inspection-evidence\/load-1\/vehicle-7\/pickup\/.+\.jpg$/
        ),
      },
    ]);
    expect(saved.evidence[0]?.localUri).toBe(nativeState.copies[0]?.destination);
    expect(saved.evidence[0]?.localUri).not.toContain('demo://');
    const commands = await listSessionCommands(saved.key);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      kind: 'upload-evidence',
      entityId: saved.evidence[0]?.id,
      status: 'queued',
    });
  });

  it('does not overwrite signatures for two vehicles on the same load', async () => {
    const vehicleA = await loadSession('load-1', 'Delivery', 'vehicle-a');
    const vehicleB = await loadSession('load-1', 'Delivery', 'vehicle-b');

    await stageSignature(vehicleA, 'consignee', 'file:///a.png');
    await stageSignature(vehicleB, 'consignee', 'file:///b.png');

    expect(nativeState.copies[0]?.destination).toContain('/vehicle-a/delivery/');
    expect(nativeState.copies[1]?.destination).toContain('/vehicle-b/delivery/');
    expect(nativeState.copies[0]?.destination).not.toBe(nativeState.copies[1]?.destination);
  });

  it('fails visibly instead of discarding unreadable inspection state', async () => {
    nativeState.values[OFFLINE_STORE_KEY] = '{not-json';

    await expect(loadSession('load-1', 'Pickup', null)).rejects.toThrow(
      'Saved offline data is unreadable'
    );
  });

  it('recovers an interrupted syncing command to queued after relaunch', async () => {
    const session = await loadSession('load-1', 'Pickup', null);
    const saved = await enqueuePhoto(session, 'file:///selected.jpg', 'front');
    const [command] = await listSessionCommands(saved.key);
    expect(await claimCommand(command.id)).toMatchObject({ status: 'syncing', attempts: 1 });

    expect(await recoverInterruptedCommands(saved.key)).toBe(1);
    expect(await listSessionCommands(saved.key)).toEqual([
      expect.objectContaining({ id: command.id, status: 'queued', attempts: 1 }),
    ]);
  });

  it('does not reclaim a command that another inspection runner is syncing', async () => {
    const first = await enqueuePhoto(
      await loadSession('load-1', 'Pickup', 'vehicle-1'),
      'file:///first.jpg',
      'front'
    );
    const second = await enqueuePhoto(
      await loadSession('load-2', 'Pickup', 'vehicle-2'),
      'file:///second.jpg',
      'front'
    );
    const [firstCommand] = await listSessionCommands(first.key);
    const [secondCommand] = await listSessionCommands(second.key);
    await claimCommand(firstCommand.id);
    await claimCommand(secondCommand.id);

    expect(await recoverInterruptedCommands(first.key)).toBe(1);
    expect(await listSessionCommands(first.key)).toEqual([
      expect.objectContaining({ status: 'queued' }),
    ]);
    expect(await listSessionCommands(second.key)).toEqual([
      expect.objectContaining({ status: 'syncing' }),
    ]);
  });

  it('serializes a legacy migration with the first v2 write', async () => {
    const legacySession: DurableInspectionSession = {
      key: 'load-legacy:vehicle-legacy:Pickup',
      loadId: 'load-legacy',
      vehicleId: 'vehicle-legacy',
      phase: 'Pickup',
      tripScope: null,
      token: null,
      inspectionId: null,
      signerName: null,
      odometer: null,
      conditions: [],
      comments: 'legacy',
      signatures: {},
      signatureLocation: null,
      evidence: [],
      damages: [],
      damageCount: 0,
      finishQueuedAt: null,
      signedAt: null,
      workflowConfirmedAt: null,
      completedAt: null,
      stopAssertedAt: null,
      conditionNoDamageAt: null,
      feedback: {
        answer: null,
        notes: null,
        dismissedAt: null,
        submittedAt: null,
      },
      updatedAt: '2026-07-27T12:00:00.000Z',
    };
    nativeState.values['billingclerk.inspection.sessions.v1'] = JSON.stringify({
      [legacySession.key]: legacySession,
    });
    nativeState.pauseLegacyRead = true;
    let markLegacyReadStarted!: () => void;
    const legacyReadStarted = new Promise<void>((resolve) => {
      markLegacyReadStarted = resolve;
    });
    nativeState.onLegacyRead = markLegacyReadStarted;

    const migration = loadSession('load-legacy', 'Pickup', 'vehicle-legacy');
    await legacyReadStarted;
    const firstWrite = saveSession({ ...legacySession, comments: 'new v2 value' });
    nativeState.releaseLegacyRead?.();

    await Promise.all([migration, firstWrite]);
    const stored = JSON.parse(
      nativeState.values[OFFLINE_STORE_KEY] ?? '{}'
    ) as {
      sessions?: Record<string, DurableInspectionSession>;
    };
    expect(stored.sessions?.[legacySession.key]?.comments).toBe('new v2 value');
  });

  it('rebases app-owned evidence after iOS moves the data container', async () => {
    // Deliberately the PRE-upgrade shape: this document was written by a build
    // that had never heard of conditionMarkId. normalizeSession is the
    // migration, so the cast is the point of the fixture, not a workaround.
    const legacySession = {
      key: 'load-legacy:vehicle-legacy:Pickup',
      loadId: 'load-legacy',
      vehicleId: 'vehicle-legacy',
      phase: 'Pickup',
      token: null,
      inspectionId: null,
      signerName: null,
      odometer: null,
      conditions: [],
      comments: null,
      signatures: {
        driver:
          'file:///old-container/Documents/inspection-evidence/load-legacy/vehicle-legacy/pickup/driver.png',
      },
      signatureLocation: null,
      evidence: [
        {
          id: 'photo-1',
          angle: 'front',
          localUri:
            'file:///old-container/Documents/inspection-evidence/load-legacy/vehicle-legacy/pickup/photo-1.jpg',
          status: 'done',
          attempts: 1,
          remoteId: 'remote-photo-1',
          error: null,
          digest: null,
          bytes: 0,
        },
      ],
      damages: [],
      damageCount: 0,
      finishQueuedAt: null,
      signedAt: '2026-07-27T12:00:00.000Z',
      workflowConfirmedAt: '2026-07-27T12:01:00.000Z',
      completedAt: '2026-07-27T12:01:00.000Z',
      feedback: {
        answer: null,
        notes: null,
        dismissedAt: null,
        submittedAt: null,
      },
      updatedAt: '2026-07-27T12:01:00.000Z',
    } as unknown as DurableInspectionSession;
    nativeState.values['billingclerk.inspection.sessions.v1'] = JSON.stringify({
      [legacySession.key]: legacySession,
    });

    const migrated = await loadSession(
      'load-legacy',
      'Pickup',
      'vehicle-legacy'
    );

    expect(migrated.evidence[0]?.localUri).toBe(
      'document:///inspection-evidence/load-legacy/vehicle-legacy/pickup/photo-1.jpg'
    );
    expect(migrated.signatures.driver).toBe(
      'document:///inspection-evidence/load-legacy/vehicle-legacy/pickup/driver.png'
    );
  });

  it('removes a copied file when the atomic manifest/outbox write fails', async () => {
    const session = await loadSession('load-1', 'Pickup', null);
    nativeState.failNextWrite = true;

    await expect(
      enqueuePhoto(session, 'file:///selected.jpg', 'front')
    ).rejects.toThrow('database or disk is full');
    expect(nativeState.deleted).toHaveLength(1);
    expect(nativeState.values[OFFLINE_STORE_KEY]).toBeUndefined();
  });

  it('resumes only authentication-blocked commands after sign-in recovery', async () => {
    const session = await loadSession('load-1', 'Pickup', null);
    const saved = await enqueuePhoto(session, 'file:///selected.jpg', 'front');
    const [command] = await listSessionCommands(saved.key);
    await claimCommand(command.id);
    await deferCommand(command.id, {
      status: 'blocked',
      errorCode: 'authentication_required',
      error: 'Sign in again.',
      blockedAuthenticationKey: 'session-a',
    });

    expect(await resumeAuthenticationCommands('session-a')).toBe(0);
    expect(await listSessionCommands(saved.key)).toEqual([
      expect.objectContaining({
        id: command.id,
        status: 'blocked',
        errorCode: 'authentication_required',
        blockedAuthenticationKey: 'session-a',
      }),
    ]);

    expect(await resumeAuthenticationCommands('session-b')).toBe(1);
    expect(await listSessionCommands(saved.key)).toEqual([
      expect.objectContaining({
        id: command.id,
        status: 'queued',
        errorCode: null,
        blockedAuthenticationKey: null,
      }),
    ]);
  });

  it('exposes the earliest durable retry deadline to the lifecycle scheduler', async () => {
    const session = await loadSession('load-1', 'Pickup', null);
    const saved = await enqueuePhoto(session, 'file:///selected.jpg', 'front');
    const [command] = await listSessionCommands(saved.key);
    await claimCommand(command.id);
    await deferCommand(command.id, {
      status: 'retryable',
      errorCode: 'http_503',
      error: 'Try again.',
      nextAttemptAt: '2026-07-27T12:00:04.000Z',
    });

    await expect(nextInspectionRetryAt()).resolves.toBe(
      '2026-07-27T12:00:04.000Z'
    );
  });

  it('queues one durable feedback command only after inspection signing is queued', async () => {
    const session = await loadSession('load-1', 'Pickup', 'vehicle-1');
    await expect(queueStopFeedback(session, 'Yes', 'Easy access')).rejects.toThrow(
      'only after the inspection is signed'
    );

    const finishing = await queueInspectionFinish(session);
    const queued = await queueStopFeedback(
      finishing,
      'No',
      '  Long wait at the gate.  '
    );
    expect(queued.feedback).toMatchObject({
      answer: 'No',
      notes: 'Long wait at the gate.',
      dismissedAt: null,
      submittedAt: null,
    });
    expect(await listSessionCommands(queued.key)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'submit-feedback',
          status: 'queued',
        }),
      ])
    );
  });

  it('isolates Trip movement evidence from the legacy direct-load session', async () => {
    const tripScope = {
      tripId: 'trip-1',
      stopId: 'stop-1',
      movementId: 'movement-1',
    };
    const direct = await loadSession('load-1', 'Pickup', 'vehicle-1');
    const trip = await loadSession(
      'load-1',
      'Pickup',
      'vehicle-1',
      tripScope
    );
    expect(trip.key).not.toBe(direct.key);
    expect(trip.key).toContain(':trip:trip-1:stop-1:movement-1');
    expect(trip.tripScope).toEqual(tripScope);
    expect(direct.tripScope).toBeNull();
  });

  it('gates Trip movement replay until authoritative signing lands', async () => {
    const trip = await loadSession('load-1', 'Delivery', 'vehicle-1', {
      tripId: 'trip-1',
      stopId: 'stop-2',
      movementId: 'movement-1',
    });
    const finished = await queueInspectionFinish(trip);
    const commands = await listSessionCommands(finished.key);
    expect(commands.some((command) => command.kind === 'confirm-workflow')).toBe(
      false
    );
    await expect(pendingTripInspectionMovementKeys()).resolves.toEqual(
      new Set(['trip-1:movement-1:Delivery'])
    );

    const sign = commands.find((command) => command.kind === 'sign-inspection');
    expect(sign).toBeDefined();
    const completed = await completeCommand(sign!.id);
    expect(completed?.completedAt).not.toBeNull();
    await expect(pendingTripInspectionMovementKeys()).resolves.toEqual(new Set());
  });
});

describe('one phone, two drivers — inspection work', () => {
  beforeEach(() => {
    nativeState.values = {};
    bindActorScope(ACTOR_UNDER_TEST);
  });

  it('a second driver signing in sees NONE of the first driver’s sessions', async () => {
    // THE DEFECT. `billingclerk.offline.store.v2` was device-global and
    // sign-out did not drain it, so the next driver on this phone inherited the
    // previous driver's signed inspections and uploaded them under their own
    // cookie.
    const mine = await loadSession('load-1', 'Pickup', 'vehicle-7');
    await enqueuePhoto(mine, 'file:///selected.jpg', 'front');
    expect(await listSessionCommands(mine.key)).toHaveLength(1);

    bindActorScope({ userId: 'second-driver', orgId: 'org-under-test' });
    expect(await listSessionCommands(mine.key)).toEqual([]);

    // Still there for the driver it belongs to.
    bindActorScope(ACTOR_UNDER_TEST);
    expect(await listSessionCommands(mine.key)).toHaveLength(1);
  });

  it('refuses to open the store with nobody signed in', async () => {
    bindActorScope(null);
    await expect(loadSession('load-1', 'Pickup', 'vehicle-7')).rejects.toThrow(
      'Saved inspection work cannot be opened without an authenticated organization scope.'
    );
    bindActorScope(ACTOR_UNDER_TEST);
  });
});

describe('the legal name the sign command is minted with', () => {
  beforeEach(() => {
    nativeState.values = {};
    bindActorScope(ACTOR_UNDER_TEST);
  });

  /**
   * D-2026-0909-9. The sign command used to carry no name at all: the send read
   * `session.signerName` off the store minutes later, and a concurrent writer
   * had regressed it to the driver's first keystroke. The mint is the last
   * point at which the name the driver actually saw is still available.
   */
  it('stamps the declared name even when the stored session already regressed', async () => {
    const session = await loadSession('load-name-1', 'Delivery', 'vehicle-1');
    const regressed = await saveSession({ ...session, signerName: 'T' });

    await queueInspectionFinish(regressed, 'Test Consignee');

    const commands = await listSessionCommands(regressed.key);
    const sign = commands.find((command) => command.kind === 'sign-inspection');
    expect(sign?.signerName).toBe('Test Consignee');
    // The store really did lose it. The command is what carries the truth.
    expect((await loadSession('load-name-1', 'Delivery', 'vehicle-1')).signerName).toBe('T');
  });

  it('a corrected spelling re-stamps the command and moves its updatedAt; an unchanged name leaves both alone', async () => {
    const session = await loadSession('load-name-3', 'Delivery', 'vehicle-1');
    const first = await queueInspectionFinish(session, 'Test Consigne');
    const before = (await listSessionCommands(first.key)).find((c) => c.kind === 'sign-inspection');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await queueInspectionFinish(first, 'Test Consignee');
    const corrected = (await listSessionCommands(first.key)).find((c) => c.kind === 'sign-inspection');
    expect(corrected?.signerName).toBe('Test Consignee');
    expect(corrected?.updatedAt).not.toBe(before?.updatedAt);
    await queueInspectionFinish(first, 'Test Consignee');
    const same = (await listSessionCommands(first.key)).find((c) => c.kind === 'sign-inspection');
    expect(same?.updatedAt).toBe(corrected?.updatedAt);
  });

  it('leaves the name null when the caller declares none, for the session fallback', async () => {
    const session = await loadSession('load-name-2', 'Delivery', 'vehicle-1');
    await queueInspectionFinish(await saveSession({ ...session, signerName: 'Ana Ruiz' }));

    const commands = await listSessionCommands(session.key);
    const sign = commands.find((command) => command.kind === 'sign-inspection');
    expect(sign?.signerName).toBeNull();
  });

  it('re-stamps a correction on a second finish, and never a sent one', async () => {
    const session = await loadSession('load-name-3', 'Delivery', 'vehicle-1');
    await queueInspectionFinish(session, 'Tets Consignee');
    await queueInspectionFinish(session, 'Test Consignee');
    const corrected = await listSessionCommands(session.key);
    expect(
      corrected.find((command) => command.kind === 'sign-inspection')?.signerName
    ).toBe('Test Consignee');

    const sign = corrected.find((command) => command.kind === 'sign-inspection')!;
    await completeCommand(sign.id);
    await queueInspectionFinish(session, 'Someone Else');

    const afterSend = await listSessionCommands(session.key);
    expect(
      afterSend.find((command) => command.kind === 'sign-inspection')?.signerName
    ).toBe('Test Consignee');
  });
});
