/**
 * The closeout gate: nothing advances the load until the driver says the whole
 * STOP is done.
 *
 * The defect this removes, and the first case reproduces it: on a two-vehicle
 * pickup, signing vehicle 1 used to fire its `confirm-workflow` immediately.
 * The load gate refused it because vehicle 2 was still owed, and the driver
 * watched a healthy load turn red — on every multi-vehicle load, every time.
 *
 * The store is REAL. Only the native edges are faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertStopCloseout,
  closeOutStopIfComplete,
  dismissStopFeedbackForStop,
  listSessionCommands,
  loadSession,
  loadSessionByKey,
  locallyAccountedVehicleIds,
  offlineLoadSummaries,
  pendingSessionKeys,
  queueInspectionFinish,
  saveSession,
  sessionsForStop,
  submitStopFeedbackForStop,
  type DurableInspectionSession,
} from './repository';
import { nextEligibleCommand } from './sync-contract';
import { mutateStore, readStore, STOP_ASSERTION_BACKFILL } from './store';
import {
  stopFeedbackMayRender,
  type StopFeedbackSessionRow,
} from '@/screens/stop-feedback-host-contract';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

function toFeedbackRow(session: DurableInspectionSession): StopFeedbackSessionRow {
  return {
    key: session.key,
    vehicleId: session.vehicleId,
    finishQueuedAt: session.finishQueuedAt,
    feedback: {
      answer: session.feedback.answer,
      dismissedAt: session.feedback.dismissedAt,
    },
  };
}

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  fileSeq: 0,
}));
const runtimeModes = vi.hoisted(() => ({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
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

async function finishedVehicle(loadId: string, vehicleId: string) {
  const session = await loadSession(loadId, 'Pickup', vehicleId);
  return queueInspectionFinish(session);
}

async function confirmOf(session: DurableInspectionSession) {
  const commands = await listSessionCommands(session.key);
  return commands.find((command) => command.kind === 'confirm-workflow');
}

/** Drive the session to the point where only the confirm is left. */
async function withEverythingElseDone(session: DurableInspectionSession) {
  return mutateStore((store) => {
    for (const command of Object.values(store.commands)) {
      if (command.sessionKey !== session.key) continue;
      if (command.kind === 'confirm-workflow') continue;
      command.status = 'done';
    }
    const stored = store.sessions[session.key]!;
    stored.token = 'token-1';
    return stored;
  });
}

beforeEach(() => {
  nativeState.values = {};
  nativeState.fileSeq = 0;
});

describe('the closeout gate', () => {
  it('leaves ZERO commands eligible when only one of two vehicles is finished', async () => {
    // The reproduction. Before the gate, vehicle 1's confirm went out here,
    // met the load gate with vehicle 2 still owed, and came back refused.
    const first = await finishedVehicle('load-1', 'vehicle-1');
    await finishedVehicle('load-1', 'vehicle-2');
    const ready = await withEverythingElseDone(first);

    const commands = await listSessionCommands(ready.key);
    expect(nextEligibleCommand(ready, commands, new Date())).toBeNull();
  });

  it('releases the confirm once the stop is asserted', async () => {
    const session = await finishedVehicle('load-2', 'vehicle-1');
    const ready = await withEverythingElseDone(session);
    expect(
      nextEligibleCommand(ready, await listSessionCommands(ready.key), new Date())
    ).toBeNull();

    await assertStopCloseout('load-2', 'Pickup', ['vehicle-1']);

    const asserted = (await loadSessionByKey(session.key))!;
    const released = nextEligibleCommand(
      asserted,
      await listSessionCommands(asserted.key),
      new Date()
    );
    expect(released?.kind).toBe('confirm-workflow');
  });

  it('SKIPS rather than stalls — feedback still flows behind the held confirm', async () => {
    const session = await finishedVehicle('load-3', 'vehicle-1');
    const ready = await withEverythingElseDone(session);
    const withFeedback = await mutateStore((store) => {
      const stored = store.sessions[ready.key]!;
      store.commands['feedback-1'] = {
        ...Object.values(store.commands).find(
          (command) => command.kind === 'confirm-workflow'
        )!,
        id: 'feedback-1',
        kind: 'submit-feedback',
        requestId: 'feedback-request-1',
        status: 'queued',
      };
      return stored;
    });

    const next = nextEligibleCommand(
      withFeedback,
      await listSessionCommands(withFeedback.key),
      new Date()
    );
    // The gate holds ONE command, not the queue.
    expect(next?.kind).toBe('submit-feedback');
  });

  it('does not report a held confirm as pending work', async () => {
    const session = await finishedVehicle('load-4', 'vehicle-1');
    await withEverythingElseDone(session);

    const summaries = await offlineLoadSummaries();
    // Counting it as pending tells a driver whose photos and signature have all
    // landed that something still needs to sync, and makes the provider run a
    // full sync pass on every foreground forever.
    expect(summaries['load-4']).toMatchObject({
      pending: 0,
      awaitingCloseout: 1,
    });
    expect(await pendingSessionKeys()).not.toContain(session.key);
  });
});

describe('assertStopCloseout', () => {
  it('is inert on a second run — no requestId or createdAt moves', async () => {
    const session = await finishedVehicle('load-5', 'vehicle-1');
    await assertStopCloseout('load-5', 'Pickup', ['vehicle-1']);
    const first = await confirmOf(session);

    expect(await assertStopCloseout('load-5', 'Pickup', ['vehicle-1'])).toBe(0);
    const second = await confirmOf(session);

    // Re-minting would issue a fresh requestId, and the server's idempotency
    // ledger would then treat a retry as a brand-new request.
    expect(second?.requestId).toBe(first?.requestId);
    expect(second?.createdAt).toBe(first?.createdAt);
  });

  it('covers a legacy session whose vehicleId is null on a one-vehicle load', async () => {
    const session = await queueInspectionFinish(
      await loadSession('load-6', 'Pickup', null)
    );

    expect(await assertStopCloseout('load-6', 'Pickup', ['vehicle-only'])).toBe(1);
    // Matching the manifest strictly would write nothing here, and the load
    // would silently never advance.
    expect((await loadSessionByKey(session.key))?.stopAssertedAt).toBeTruthy();
  });

  it('does not assert a vehicle that is not on the manifest', async () => {
    const session = await finishedVehicle('load-7', 'vehicle-gone');

    expect(await assertStopCloseout('load-7', 'Pickup', ['vehicle-1'])).toBe(0);
    expect((await loadSessionByKey(session.key))?.stopAssertedAt).toBeNull();
  });
});

describe('closeOutStopIfComplete — the satisfying path', () => {
  it('does NOT close out while a vehicle is still owed', async () => {
    const first = await finishedVehicle('load-20', 'vehicle-1');
    await loadSession('load-20', 'Pickup', 'vehicle-2');

    expect(
      await closeOutStopIfComplete('load-20', 'Pickup', ['vehicle-1', 'vehicle-2'])
    ).toBe(false);
    expect((await loadSessionByKey(first.key))?.stopAssertedAt).toBeNull();
  });

  it('closes out and releases EVERY held confirm when the last car lands', async () => {
    const first = await finishedVehicle('load-21', 'vehicle-1');
    const second = await finishedVehicle('load-21', 'vehicle-2');

    expect(
      await closeOutStopIfComplete('load-21', 'Pickup', ['vehicle-1', 'vehicle-2'])
    ).toBe(true);
    // BOTH, not just the one that finished last. An early return here would
    // strand the other vehicle's confirm forever, and every test that only
    // looked at one session would still pass.
    expect((await loadSessionByKey(first.key))?.stopAssertedAt).toBeTruthy();
    expect((await loadSessionByKey(second.key))?.stopAssertedAt).toBeTruthy();
  });

  it('closes out a legacy one-vehicle load with an empty manifest', async () => {
    const session = await queueInspectionFinish(
      await loadSession('load-22', 'Pickup', null)
    );

    expect(await closeOutStopIfComplete('load-22', 'Pickup', [])).toBe(true);
    expect((await loadSessionByKey(session.key))?.stopAssertedAt).toBeTruthy();
  });
});

describe('assertStopCloseout — multi-session and recovery', () => {
  it('stamps every session on the stop and reports how many', async () => {
    await finishedVehicle('load-23', 'vehicle-1');
    await finishedVehicle('load-23', 'vehicle-2');
    await finishedVehicle('load-23', 'vehicle-3');

    expect(
      await assertStopCloseout('load-23', 'Pickup', [
        'vehicle-1',
        'vehicle-2',
        'vehicle-3',
      ])
    ).toBe(3);
  });

  it('re-mints a confirm that was pruned away', async () => {
    const session = await finishedVehicle('load-24', 'vehicle-1');
    await mutateStore((store) => {
      for (const [key, command] of Object.entries(store.commands)) {
        if (command.kind === 'confirm-workflow') delete store.commands[key];
      }
      return store.sessions[session.key]!;
    });
    expect(await confirmOf(session)).toBeUndefined();

    await assertStopCloseout('load-24', 'Pickup', ['vehicle-1']);

    // An asserted stop with nothing queued to advance it is the "never leaves
    // VinVerified" dead end, arrived at from the other direction.
    expect(await confirmOf(session)).toBeTruthy();
  });
});

describe('locallyAccountedVehicleIds', () => {
  it('counts a vehicle finished on THIS phone, with nothing sent', async () => {
    await finishedVehicle('load-8', 'vehicle-1');
    await loadSession('load-8', 'Pickup', 'vehicle-2');

    // vehicle-2 has a session but never finished. `finishQueuedAt` is the line,
    // not session existence — which is true after the first photo.
    expect(
      await locallyAccountedVehicleIds('load-8', 'Pickup', [
        'vehicle-1',
        'vehicle-2',
      ])
    ).toEqual(new Set(['vehicle-1']));
  });

  it('does not read across phases', async () => {
    await queueInspectionFinish(
      await loadSession('load-9', 'Delivery', 'vehicle-1')
    );

    expect(
      await locallyAccountedVehicleIds('load-9', 'Pickup', ['vehicle-1'])
    ).toEqual(new Set());
  });
});

describe('the one-time back-fill', () => {
  it('honours the promise a pre-upgrade session already carried', async () => {
    // A v2 document with a finished session, no stopAssertedAt key, and no
    // migration marker: exactly what an older build wrote.
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
      version: 2,
      commands: {},
      sessions: {
        'load-10:vehicle-1:Pickup': {
          key: 'load-10:vehicle-1:Pickup',
          loadId: 'load-10',
          vehicleId: 'vehicle-1',
          phase: 'Pickup',
          token: null,
          inspectionId: null,
          signerName: 'Ana',
          odometer: null,
          conditions: [],
          comments: null,
          signatures: {},
          signatureLocation: null,
          evidence: [],
          damages: [],
          damageCount: 0,
          finishQueuedAt: '2026-08-14T10:00:00.000Z',
          signedAt: null,
          workflowConfirmedAt: null,
          completedAt: null,
          feedback: {
            answer: null,
            notes: null,
            dismissedAt: null,
            submittedAt: null,
          },
          updatedAt: '2026-08-14T10:00:00.000Z',
        },
      },
    });

    const store = await readStore();
    // Without this the driver signs Tuesday offline, updates overnight,
    // reconnects Wednesday, and the load silently never leaves VinVerified.
    expect(store.sessions['load-10:vehicle-1:Pickup']?.stopAssertedAt).toBe(
      '2026-08-14T10:00:00.000Z'
    );
    expect(store.migrations).toContain(STOP_ASSERTION_BACKFILL);
  });

  it('does NOT back-fill a session written after the marker exists', async () => {
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
      version: 2,
      commands: {},
      migrations: [STOP_ASSERTION_BACKFILL],
      sessions: {
        'load-11:vehicle-1:Pickup': {
          key: 'load-11:vehicle-1:Pickup',
          loadId: 'load-11',
          vehicleId: 'vehicle-1',
          phase: 'Pickup',
          token: null,
          inspectionId: null,
          signerName: 'Ana',
          odometer: null,
          conditions: [],
          comments: null,
          signatures: {},
          signatureLocation: null,
          evidence: [],
          damages: [],
          damageCount: 0,
          finishQueuedAt: '2026-08-15T10:00:00.000Z',
          signedAt: null,
          workflowConfirmedAt: null,
          completedAt: null,
          stopAssertedAt: null,
          feedback: {
            answer: null,
            notes: null,
            dismissedAt: null,
            submittedAt: null,
          },
          updatedAt: '2026-08-15T10:00:00.000Z',
        },
      },
    });

    const store = await readStore();
    // The same default written into `normalizeSession` would back-fill this one
    // too — and the closeout gate would be a no-op from day one.
    expect(store.sessions['load-11:vehicle-1:Pickup']?.stopAssertedAt).toBeNull();
  });
});

describe('the Stop Feedback host — real store, real manifest (A14)', () => {
  const MANIFEST = ['vehicle-1', 'vehicle-2', 'vehicle-3'];

  it('has nothing to show after vehicle 1 of 3', async () => {
    await finishedVehicle('load-30', 'vehicle-1');
    await loadSession('load-30', 'Pickup', 'vehicle-2');
    await loadSession('load-30', 'Pickup', 'vehicle-3');

    const rows = (await sessionsForStop('load-30', 'Pickup')).map(toFeedbackRow);
    expect(stopFeedbackMayRender(rows, MANIFEST)).toBe(false);
  });

  it('is ready with exactly one offer after vehicle 3 finishes', async () => {
    await finishedVehicle('load-31', 'vehicle-1');
    await finishedVehicle('load-31', 'vehicle-2');
    await finishedVehicle('load-31', 'vehicle-3');

    const rows = (await sessionsForStop('load-31', 'Pickup')).map(toFeedbackRow);
    expect(stopFeedbackMayRender(rows, MANIFEST)).toBe(true);
  });

  it('writes dismissedAt on all three sessions, and it never returns', async () => {
    await finishedVehicle('load-32', 'vehicle-1');
    await finishedVehicle('load-32', 'vehicle-2');
    await finishedVehicle('load-32', 'vehicle-3');

    const touched = await dismissStopFeedbackForStop('load-32', 'Pickup', MANIFEST);
    expect(touched.sort()).toEqual(
      [
        'load-32:vehicle-1:Pickup',
        'load-32:vehicle-2:Pickup',
        'load-32:vehicle-3:Pickup',
      ].sort()
    );

    const sessions = await sessionsForStop('load-32', 'Pickup');
    expect(sessions.every((session) => session.feedback.dismissedAt)).toBe(true);

    // Never returns: every finish condition is still met, but the dismissal
    // stands — re-checking must not flip back to true.
    expect(stopFeedbackMayRender(sessions.map(toFeedbackRow), MANIFEST)).toBe(
      false
    );
  });

  it('leaves a session outside the manifest untouched by the dismissal', async () => {
    await finishedVehicle('load-33', 'vehicle-1');
    await finishedVehicle('load-33', 'vehicle-stray');

    await dismissStopFeedbackForStop('load-33', 'Pickup', ['vehicle-1']);

    const sessions = await sessionsForStop('load-33', 'Pickup');
    expect(
      sessions.find((session) => session.vehicleId === 'vehicle-1')?.feedback
        .dismissedAt
    ).toBeTruthy();
    expect(
      sessions.find((session) => session.vehicleId === 'vehicle-stray')
        ?.feedback.dismissedAt
    ).toBeNull();
  });
});

/**
 * The exact condition `inspection-screen.tsx`'s legacy per-session recovery
 * check reads (mirrored, not approximated — copy this string verbatim from
 * the screen if it ever changes): `stored.finishQueuedAt &&
 * !stored.feedback.answer && !stored.feedback.dismissedAt`. A session that
 * still satisfies this after a Workspace submission is one that re-prompts
 * the driver the next time they open that vehicle.
 */
function legacyRecoveryWouldReprompt(session: DurableInspectionSession): boolean {
  return Boolean(
    session.finishQueuedAt &&
      !session.feedback.answer &&
      !session.feedback.dismissedAt
  );
}

describe('submitStopFeedbackForStop — the gatekeeper finding (A14 fix)', () => {
  const MANIFEST = ['vehicle-1', 'vehicle-2', 'vehicle-3'];

  it('leaves NO sibling re-promptable through the legacy per-session check', async () => {
    await finishedVehicle('load-40', 'vehicle-1');
    await finishedVehicle('load-40', 'vehicle-2');
    await finishedVehicle('load-40', 'vehicle-3');

    await submitStopFeedbackForStop('load-40', 'Pickup', MANIFEST, 'Yes', '');

    const sessions = await sessionsForStop('load-40', 'Pickup');
    expect(sessions).toHaveLength(3);
    // The defect, reproduced against the FIX: before the fix, two of these
    // three still had `finishQueuedAt` set with `answer` and `dismissedAt`
    // both null — legacyRecoveryWouldReprompt was true on the siblings, which
    // is up to eight re-asks on a nine-car pickup. It must be false on ALL
    // THREE now, target included.
    for (const session of sessions) {
      expect(legacyRecoveryWouldReprompt(session)).toBe(false);
    }
  });

  it('never renders again on the Workspace after a Workspace submission', async () => {
    await finishedVehicle('load-41', 'vehicle-1');
    await finishedVehicle('load-41', 'vehicle-2');
    await finishedVehicle('load-41', 'vehicle-3');

    await submitStopFeedbackForStop('load-41', 'Pickup', MANIFEST, 'No', 'Late gate.');

    const sessions = await sessionsForStop('load-41', 'Pickup');
    expect(stopFeedbackMayRender(sessions.map(toFeedbackRow), MANIFEST)).toBe(
      false
    );
  });

  it('queues submit-feedback on exactly the deterministic target session', async () => {
    await finishedVehicle('load-42', 'vehicle-1');
    await finishedVehicle('load-42', 'vehicle-2');
    await finishedVehicle('load-42', 'vehicle-3');

    const touched = await submitStopFeedbackForStop(
      'load-42',
      'Pickup',
      MANIFEST,
      'Yes',
      ''
    );
    const target = touched.find((session) => session.feedback.answer);
    expect(target?.key).toBe('load-42:vehicle-1:Pickup');
    expect(
      (await listSessionCommands(target!.key)).some(
        (command) => command.kind === 'submit-feedback'
      )
    ).toBe(true);
    // Siblings carry no answer and no submit-feedback command of their own.
    for (const key of ['load-42:vehicle-2:Pickup', 'load-42:vehicle-3:Pickup']) {
      const sibling = touched.find((session) => session.key === key);
      expect(sibling?.feedback.answer).toBeNull();
      expect(
        (await listSessionCommands(key)).some(
          (command) => command.kind === 'submit-feedback'
        )
      ).toBe(false);
    }
  });

  it('throws before writing anything when the target has not finished', async () => {
    // Persisted (so the target lookup finds it) but never finished — the
    // `finishQueuedAt` gate this shares with `queueStopFeedback`.
    await saveSession(await loadSession('load-43', 'Pickup', 'vehicle-1'));

    await expect(
      submitStopFeedbackForStop('load-43', 'Pickup', ['vehicle-1'], 'Yes', '')
    ).rejects.toThrow(/available only after the inspection is signed/);
    expect(
      (await sessionsForStop('load-43', 'Pickup'))[0]?.feedback.answer
    ).toBeNull();
  });
});
