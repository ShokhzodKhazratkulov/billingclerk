/**
 * One wedged store must not strand the others — and must not do it quietly.
 *
 * The composition is exercised against the REAL stores and the REAL corrupt
 * document, not a stub that throws on cue. A fake thrower would prove the
 * try/catch compiles; it would not prove that the thing which actually throws
 * in the field — `readOutboxUnsafe` refusing a document it cannot read — is
 * caught where the pass needs it caught.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const DRIVER_OUTBOX_KEY = actorScopedKey('billingclerk.driver.outbox.v1', ACTOR_UNDER_TEST);

const state = vi.hoisted(() => ({
  store: new Map<string, string>(),
  online: true,
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => state.store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      state.store.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      state.store.delete(key);
    }),
  },
}));

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: state.online,
    isInternetReachable: state.online,
  })),
}));

vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///documents/' } },
  Directory: class {},
  File: class {},
}));

vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));

// `driver-outbox-sync` reaches the network layer, which reaches React Native's
// untranspiled Flow. Without these the suite reports "Unexpected token 'typeof'"
// and collects ZERO tests — a green-looking file that asserts nothing (C-35).
vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
  apiRequestWithDeadline: vi.fn(),
}));

vi.mock('@/lib/finance', () => ({
  reportCodCollected: vi.fn(),
  submitExpense: vi.fn(),
}));

const { QUEUE_TIMEOUT_MESSAGE, runSyncQueue, syncFailureNotice } = await import(
  './sync-isolation'
);
const { syncDriverOutbox } = await import('./driver-outbox-sync');
const { readConfirmState, chainLandedConfirmations } = await import(
  './driver-outbox-chain'
);

const DRIVER_KEY = DRIVER_OUTBOX_KEY;

beforeEach(() => {
  state.store.clear();
  state.online = true;
});

describe('syncFailureNotice', () => {
  it('says nothing when every queue drained', () => {
    expect(syncFailureNotice([])).toBeNull();
  });

  it('names the wedged store and says the rest still works', () => {
    const notice = syncFailureNotice([
      { queue: 'driver-commands', message: 'Saved driver commands are unreadable.' },
    ]);
    expect(notice).toContain('Saved stop commands on this iPhone cannot be read');
    expect(notice).toContain('Everything else is still sending');
    // The driver is told to KEEP the install — a reinstall is what destroys the
    // work that is still sitting in the unreadable document.
    expect(notice).toContain('keep the app installed');
  });

  it('names the first and counts the rest rather than stacking sentences', () => {
    const notice = syncFailureNotice([
      { queue: 'inspection', message: 'a' },
      { queue: 'pti', message: 'b' },
      { queue: 'operations', message: 'c' },
    ]);
    expect(notice).toContain('Saved inspection work on this iPhone cannot be read');
    expect(notice).toContain('(+2 more)');
    expect(notice).not.toContain('Saved messages');
  });

  it('has driver copy for every queue, so none can surface as undefined', () => {
    for (const queue of [
      'inspection',
      'driver-commands',
      'trip-commands',
      'operations',
      'pti',
    ] as const) {
      const notice = syncFailureNotice([{ queue, message: 'x' }]);
      expect(notice).toBeTruthy();
      expect(notice).not.toContain('undefined');
    }
  });
});

describe('runSyncQueue', () => {
  it('returns the value and reports nothing on success', async () => {
    const failures: unknown[] = [];
    const result = await runSyncQueue('pti', async () => 42, (f) => failures.push(f));
    expect(result).toBe(42);
    expect(failures).toEqual([]);
  });

  it('contains a throw, reports it, and returns undefined', async () => {
    const failures: { queue: string; message: string }[] = [];
    const result = await runSyncQueue(
      'driver-commands',
      async () => {
        throw new Error('Saved driver commands are unreadable.');
      },
      (f) => failures.push(f)
    );
    expect(result).toBeUndefined();
    expect(failures).toEqual([
      { queue: 'driver-commands', message: 'Saved driver commands are unreadable.' },
    ]);
  });

  it('reports a non-Error throw rather than losing it', async () => {
    const failures: { queue: string; message: string }[] = [];
    await runSyncQueue('operations', async () => {
      throw 'a string';
    }, (f) => failures.push(f));
    expect(failures).toHaveLength(1);
    expect(failures[0].message).toBe('This queue could not be read.');
  });
});

/**
 * THE DEFECT. Before isolation, a corrupt driver-outbox document threw out of
 * the middle of the sync pass, so every queue after it — plus every C-4
 * invalidation, the summary refresh and the arming of the app's only self-retry
 * timer — never ran again on any trigger, with the rejection swallowed by
 * `void syncNow()`.
 */
describe('a corrupt driver-outbox document', () => {
  /** Exactly what a version bump or a truncated write leaves behind. */
  function corruptTheDriverOutbox() {
    state.store.set(DRIVER_KEY, JSON.stringify({ version: 9, intents: {} }));
  }

  const noopSync = {
    authenticationKey: 'session-1',
    isDemo: true,
    executeWorkflow: async () => undefined,
    gates: {
      pendingPickupConfirmLoadIds: new Set<string>(),
      pendingDeliveryConfirmLoadIds: new Set<string>(),
    },
    observedState: () => undefined,
    observedVehicleId: () => null,
  } as Parameters<typeof syncDriverOutbox>[0];

  it('really does throw — the premise of the whole fix', async () => {
    corruptTheDriverOutbox();
    await expect(syncDriverOutbox(noopSync)).rejects.toThrow(/unsupported format/);
  });

  it('throws from the CHAIN too, which reads both stores', async () => {
    corruptTheDriverOutbox();
    const { landed } = await readConfirmState();
    await expect(
      chainLandedConfirmations(landed, () => undefined, () => true)
    ).rejects.toThrow(/unsupported format/);
  });

  it('lets its SIBLINGS finish, and reports the failure', async () => {
    corruptTheDriverOutbox();
    const failures: { queue: string }[] = [];
    const fail = (f: { queue: string }) => failures.push(f);
    const ran: string[] = [];

    // The pass, in its real order and with the real thrower in the middle.
    await runSyncQueue('inspection', async () => {
      ran.push('inspection');
    }, fail);
    await runSyncQueue('driver-commands', async () => {
      const { landed } = await readConfirmState();
      await chainLandedConfirmations(landed, () => undefined, () => true);
      return syncDriverOutbox(noopSync);
    }, fail);
    await runSyncQueue('operations', async () => {
      ran.push('operations');
    }, fail);
    await runSyncQueue('pti', async () => {
      ran.push('pti');
    }, fail);

    // Everything downstream of the wedged store still drained.
    expect(ran).toEqual(['inspection', 'operations', 'pti']);
    // And the driver is told, rather than shown a healthy-looking app.
    expect(failures.map((f) => f.queue)).toEqual(['driver-commands']);
    expect(syncFailureNotice(failures as never)).toContain(
      'Saved stop commands on this iPhone cannot be read'
    );
  });

  it('does not stop the retry timer from being armed', async () => {
    // The timer is the only thing that recovers the app without a radio flip or
    // a foregrounding, so a throw while reading ANY store must not reach it.
    corruptTheDriverOutbox();
    const failures: unknown[] = [];
    const { nextDriverRetryAt } = await import('./driver-outbox');
    const retryAt = await runSyncQueue('driver-commands', () => nextDriverRetryAt(), (f) =>
      failures.push(f)
    );
    expect(retryAt).toBeUndefined();
    expect(failures).toHaveLength(1);
  });
});

/**
 * A source guard, and it reads CODE — comments are stripped first.
 *
 * The C-38 lesson is that a guard which can match its own explaining comment
 * proves nothing. This one asserts the call shape and that no queue is left
 * bare, which is a tree property; the behaviour is proved by the composition
 * test above, against the real corrupt document.
 */
describe('the sync pass wraps every queue', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../providers/offline-sync-provider.tsx', import.meta.url)),
    'utf8'
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  it('names all five queues in runSyncQueue calls', () => {
    for (const queue of [
      'inspection',
      'driver-commands',
      'trip-commands',
      'operations',
      'pti',
    ]) {
      // Whitespace-tolerant: the assertion is about the CALL, not the
      // formatter's line breaks.
      expect(source).toMatch(new RegExp(`runSyncQueue\\(\\s*'${queue}'`));
    }
  });

  it('never calls the queue drains outside a boundary', () => {
    // Each of these throws on an unreadable document. If one appears without a
    // `runSyncQueue` between it and the pass body, the composition regressed.
    for (const call of [
      'syncDriverOutbox(',
      'chainLandedConfirmations(',
      'synchronizeOperationsOutbox(',
      'syncPtiDraft(',
      'syncInspectionSession(',
      'syncTripCommandQueue(',
    ]) {
      const index = source.indexOf(call);
      expect(index, `${call} is missing`).toBeGreaterThan(-1);
      // The nearest preceding `runSyncQueue` must be closer than the nearest
      // preceding `const run = (async () =>` that opens the unguarded body.
      const guardAt = source.lastIndexOf('runSyncQueue(', index);
      const bodyAt = source.lastIndexOf('const run = (async () =>', index);
      expect(guardAt, `${call} is not inside a runSyncQueue boundary`).toBeGreaterThan(
        bodyAt
      );
    }
  });

  it('collects the failures instead of dropping them', () => {
    expect(source).toContain('setSyncFailures(failures)');
  });
});

describe('a queue that never answers', () => {
  it('a queue that HANGS costs only itself', async () => {
    // THE DEFECT (F2). The boundary was a try/catch, and a try/catch does not
    // catch a HANG. iOS holds a socket open for minutes on a captive portal, so
    // an unbounded request stopped the pass BEFORE `setSyncFailures` and before
    // the retry timer was armed — and `running.current` then coalesced every
    // later trigger into that dead promise. The app never synced again and said
    // nothing. This is the hang, not a throw: `work()` never settles.
    vi.useFakeTimers();
    try {
      const failures: { queue: string; message: string }[] = [];
      let released = false;
      const hung = runSyncQueue(
        'inspection',
        () => new Promise<void>(() => undefined),
        (failure) => failures.push(failure)
      ).then(() => {
        released = true;
      });

      await vi.advanceTimersByTimeAsync(119_000);
      expect(released).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await hung;

      expect(released).toBe(true);
      expect(failures).toEqual([
        { queue: 'inspection', message: QUEUE_TIMEOUT_MESSAGE },
      ]);

      // And the queue AFTER it still runs — the whole point of the boundary.
      const after = await runSyncQueue('pti', async () => 'drained', () => undefined);
      expect(after).toBe('drained');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no timer behind when the queue answers in time', async () => {
    vi.useFakeTimers();
    try {
      await runSyncQueue('operations', async () => undefined, () => undefined);
      // A leaked deadline would fire into a later pass and report a healthy
      // queue as wedged.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
